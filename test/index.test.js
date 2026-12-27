'use strict';

// Loads the real index.js in a vm context with a fake `browser` API and drives the listeners it registers.
// Run with: node --test

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');

const PAGE = 'https://example.com/';
const I2P = 'http://example.i2p/page';
const REDIRECTED = {header: I2P, message: I2P};
const NOT_REDIRECTED = {header: null, message: null};

async function ticks(count) {
	for (let i = 0; i < count; i++) await new Promise(setImmediate);
}

// Long enough for every fake browser operation below to finish
const settle = () => ticks(50);

function startExtension() {
	const listeners = {};
	const event = (name) => ({addListener: (listener) => { listeners[name] = listener; }});
	const tabUpdates = [];
	const logs = [];

	const browser = {
		webRequest: {
			onHeadersReceived: {
				// Firefox only delivers the request types a listener asks for, or every type if it names none
				addListener(listener, filter) {
					listeners.headers = (details) => {
						if (!filter.types || filter.types.includes(details.type)) return listener(details);
					};
				}
			}
		},
		runtime: {onMessage: event('message')},
		tabs: {update: async (id, {url}) => { tabUpdates.push({id, url}); }}
	};

	vm.runInNewContext(SOURCE, {
		browser,
		URL,
		console: {log: (...args) => { logs.push(args.join(' ')); }}
	});

	let nextTab = 1;
	return {
		logs,
		// Where a response of this request type is redirected to, if anywhere
		async respond(type, url = PAGE, i2p = I2P) {
			const blocking = await listeners.headers({
				type,
				url,
				responseHeaders: [{name: 'I2P-Location', value: i2p}]
			});
			return blocking?.redirectUrl ?? null;
		},
		// Sends a page down both paths now; await the returned function for where each one was redirected
		visit(url = PAGE, i2p = I2P) {
			const id = nextTab++;
			const header = this.respond('main_frame', url, i2p);
			listeners.message({type: 'I2P_LOCATION_FOUND', i2pLocation: i2p}, {tab: {id, url}});
			return async () => {
				const redirectUrl = await header;
				await settle();
				const update = tabUpdates.find((entry) => entry.id === id);
				return {header: redirectUrl, message: update?.url ?? null};
			};
		}
	};
}

async function startAndSettle() {
	const extension = startExtension();
	await settle();
	return extension;
}

test('redirects a page that advertises an I2P address', async () => {
	const extension = await startAndSettle();
	assert.deepEqual(await extension.visit()(), REDIRECTED);
});

for (const type of ['sub_frame', 'image', 'script', 'stylesheet', 'xmlhttprequest', 'object', 'other']) {
	test(`does not redirect a response of type ${type}`, async () => {
		const beforeLoad = startExtension();
		assert.equal(await beforeLoad.respond(type), null);

		const extension = await startAndSettle();
		assert.equal(await extension.respond(type), null);
		assert.equal(await extension.respond('main_frame'), I2P);
	});
}

for (const [name, url, i2p] of [
	['the page is served over http', 'http://example.com/', I2P],
	['the page is already an i2p site', 'https://other.i2p/', I2P],
	['the target is not an i2p host', PAGE, 'https://example.org/'],
	['the target is not http(s)', PAGE, 'ftp://example.i2p/'],
	['the target only ends in the letters "i2p"', PAGE, 'http://fooi2p/'],
	['the target is a subdomain of a host that only ends in "i2p"', PAGE, 'http://www.fooi2p/'],
	['the target has no name before ".i2p"', PAGE, 'http://.i2p/']
]) {
	test(`does not redirect when ${name}`, async () => {
		const beforeLoad = startExtension();
		assert.deepEqual(await beforeLoad.visit(url, i2p)(), NOT_REDIRECTED);

		const extension = await startAndSettle();
		assert.deepEqual(await extension.visit(url, i2p)(), NOT_REDIRECTED);
	});
}

test('redirects a page whose own host only ends in the letters "i2p"', async () => {
	const extension = await startAndSettle();
	assert.deepEqual(await extension.visit('https://fooi2p/')(), REDIRECTED);
});

for (const address of ['', 'not a url', '/page', 'example.i2p', 'http://', 'http://[i2p/']) {
	test(`ignores and logs the invalid address "${address}"`, async () => {
		const beforeLoad = startExtension();
		assert.deepEqual(await beforeLoad.visit(PAGE, address)(), NOT_REDIRECTED);
		assert.match(beforeLoad.logs.join('\n'), /Invalid i2p-Location/);

		const extension = await startAndSettle();
		assert.deepEqual(await extension.visit(PAGE, address)(), NOT_REDIRECTED);
		assert.match(extension.logs.join('\n'), /Invalid i2p-Location/);
		assert.deepEqual(await extension.visit()(), REDIRECTED);
	});
}
