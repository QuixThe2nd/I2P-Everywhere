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
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

const PAGE = 'https://example.com/';
const I2P = 'http://example.i2p/page';
const REDIRECTED = {header: I2P, message: I2P};
const NOT_REDIRECTED = {header: null, message: null};

async function ticks(count) {
	for (let i = 0; i < count; i++) await new Promise(setImmediate);
}

// Long enough for every fake browser operation below to finish
const settle = () => ticks(50);

// The storage.local area. It outlives the extension, so starting twice with the same disk is a browser restart.
class Disk {
	constructor(data = {}) {
		this.data = data;
		this.readGate = Promise.resolve();
		this.readError = null;
		this.writeError = null;
		this.writeTicks = [];
	}

	// Keep reads pending until the returned function is called
	holdReads() {
		let release;
		this.readGate = new Promise((resolve) => { release = resolve; });
		return release;
	}

	async get(key) {
		const snapshot = key in this.data ? {[key]: this.data[key]} : {};
		await this.readGate;
		if (this.readError) throw this.readError;
		return snapshot;
	}

	async set(items) {
		const copy = {...items};
		await ticks(this.writeTicks.shift() ?? 0);
		if (this.writeError) throw this.writeError;
		Object.assign(this.data, copy);
	}
}

function startExtension(disk = new Disk()) {
	const listeners = {};
	const event = (name) => ({addListener: (listener) => { listeners[name] = listener; }});
	const tabUpdates = [];
	// The address each open tab shows now
	const tabs = new Map();
	const errors = [];
	const logs = [];
	let title = null;
	let icon = null;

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
		tabs: {
			get: async (id) => {
				if (!tabs.has(id)) throw new Error(`Invalid tab ID: ${id}`);
				return {id, url: tabs.get(id)};
			},
			update: async (id, {url}) => { tabUpdates.push({id, url}); }
		}
	};
	// As in Firefox, these APIs only exist with their manifest entries
	if (MANIFEST.permissions.includes('storage')) {
		browser.storage = {local: disk};
	}
	if (MANIFEST.browser_action) {
		browser.browserAction = {
			onClicked: event('click'),
			setIcon: async (details) => { icon = details.path; },
			setTitle: async (details) => { title = details.title; }
		};
	}

	vm.runInNewContext(SOURCE, {
		browser,
		URL,
		console: {log: (...args) => { logs.push(args.join(' ')); }, error: (...args) => { errors.push(args); }}
	});
	const registeredAtStartup = Object.keys(listeners).sort();

	let nextTab = 1;
	return {
		errors,
		tabs,
		logs,
		registeredAtStartup,
		click: () => listeners.click({}),
		// What the toolbar button shows: true, false, or null while nothing has been shown yet
		displayed() {
			if (title === null && icon === null) return null;
			const enabled = title.includes('Enabled');
			assert.equal(title.includes('Disabled'), !enabled, 'the tooltip names one state');
			for (const file of Object.values(icon)) {
				assert.equal(file.includes('icon-enabled'), enabled, 'icon and tooltip disagree');
				assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} is missing`);
			}
			return enabled;
		},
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
			tabs.set(id, url);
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

async function startAndSettle(disk) {
	const extension = startExtension(disk);
	await settle();
	return extension;
}

test('redirects a page that advertises an I2P address', async () => {
	const extension = await startAndSettle();
	assert.deepEqual(await extension.visit()(), REDIRECTED);
});

test('registers every listener synchronously, as Firefox needs to replay startup events', () => {
	assert.deepEqual(startExtension().registeredAtStartup, ['click', 'headers', 'message']);
});

test('is enabled when nothing is saved', async () => {
	const extension = await startAndSettle();

	assert.equal(extension.displayed(), true);
	assert.deepEqual(await extension.visit()(), REDIRECTED);
});

test('turning it off stops both paths, turning it back on restores both', async () => {
	const extension = await startAndSettle();

	extension.click();
	await settle();
	assert.equal(extension.displayed(), false);
	assert.deepEqual(await extension.visit()(), NOT_REDIRECTED);

	extension.click();
	await settle();
	assert.equal(extension.displayed(), true);
	assert.deepEqual(await extension.visit()(), REDIRECTED);
});

test('the choice survives a browser restart', async () => {
	const disk = new Disk();
	(await startAndSettle(disk)).click();
	await settle();

	const restarted = await startAndSettle(disk);
	assert.deepEqual(await restarted.visit()(), NOT_REDIRECTED);
	assert.equal(restarted.displayed(), false);

	restarted.click();
	await settle();
	const restartedAgain = await startAndSettle(disk);
	assert.deepEqual(await restartedAgain.visit()(), REDIRECTED);
	assert.equal(restartedAgain.displayed(), true);
});

for (const [saved, expected] of [[false, NOT_REDIRECTED], [true, REDIRECTED]]) {
	test(`a page arriving before the saved value (${saved}) loads follows the saved value`, async () => {
		const disk = new Disk({enableRedirect: saved});
		const release = disk.holdReads();
		const extension = startExtension(disk);

		let decided = false;
		const outcome = extension.visit()().then((result) => {
			decided = true;
			return result;
		});
		await settle();
		assert.equal(decided, false, 'nothing is decided before the saved value has loaded');
		assert.equal(extension.displayed(), null, 'no state is shown before the saved value has loaded');

		release();
		assert.deepEqual(await outcome, expected);
		assert.equal(extension.displayed(), saved);
	});
}

for (const saved of [undefined, true, false]) {
	test(`a click before the saved value (${saved}) loads flips it`, async () => {
		const disk = new Disk(saved === undefined ? {} : {enableRedirect: saved});
		const release = disk.holdReads();
		const extension = startExtension(disk);
		const flipped = saved === false;

		const outcome = extension.visit();
		extension.click();
		await settle();
		release();

		// The page was still undecided when the user clicked, so it follows the click
		assert.deepEqual(await outcome(), flipped ? REDIRECTED : NOT_REDIRECTED);
		assert.equal(extension.displayed(), flipped);
		assert.equal((await startAndSettle(disk)).displayed(), flipped);
	});
}

for (const [name, change, expected] of [
	['is not redirected once it shows another site', (tabs, id) => tabs.set(id, 'https://other.example/'), null],
	['is left alone once it is closed', (tabs, id) => tabs.delete(id), null],
	['is still redirected when the page only changed its own path', (tabs, id) => tabs.set(id, `${PAGE}#top`), I2P]
]) {
	test(`a tab that was waiting for the saved value ${name}`, async () => {
		const disk = new Disk();
		const release = disk.holdReads();
		const extension = startExtension(disk);

		const outcome = extension.visit();
		const [id] = extension.tabs.keys();
		change(extension.tabs, id);
		release();

		assert.equal((await outcome()).message, expected);
	});
}

test('rapid clicks save the state that is displayed last, even when the first write is slow', async () => {
	for (const clicks of [2, 3]) {
		const disk = new Disk();
		const extension = await startAndSettle(disk);

		disk.writeTicks = [10, 5, 0];
		for (let i = 0; i < clicks; i++) {
			extension.click();
			await ticks(1);
		}
		await settle();

		assert.equal(extension.displayed(), clicks % 2 === 0);
		assert.equal((await startAndSettle(disk)).displayed(), extension.displayed());
	}
});

test('rapid clicks before the saved value loads all count', async () => {
	const disk = new Disk({enableRedirect: false});
	const release = disk.holdReads();
	const extension = startExtension(disk);

	for (let i = 0; i < 3; i++) extension.click();
	release();
	await settle();

	assert.equal(extension.displayed(), true);
	assert.equal((await startAndSettle(disk)).displayed(), true);
});

test('falls back to enabled and keeps working when storage cannot be read', async () => {
	const disk = new Disk({enableRedirect: false});
	disk.readError = new Error('read failed');
	const extension = startExtension(disk);

	assert.deepEqual(await extension.visit()(), REDIRECTED);
	assert.equal(extension.displayed(), true);
	assert.ok(extension.errors.flat().includes(disk.readError), 'the error is logged');

	extension.click();
	await settle();
	assert.equal(extension.displayed(), false);
	assert.deepEqual(await extension.visit()(), NOT_REDIRECTED);
});

test('still toggles for the session when storage cannot be written, and saves again once it can', async () => {
	const disk = new Disk();
	const extension = await startAndSettle(disk);

	disk.writeError = new Error('write failed');
	extension.click();
	await settle();
	assert.equal(extension.displayed(), false);
	assert.deepEqual(await extension.visit()(), NOT_REDIRECTED);
	assert.ok(extension.errors.flat().includes(disk.writeError), 'the error is logged');

	extension.click();
	await settle();
	assert.equal(extension.displayed(), true);
	assert.deepEqual(await extension.visit()(), REDIRECTED);

	disk.writeError = null;
	extension.click();
	await settle();
	assert.equal((await startAndSettle(disk)).displayed(), false);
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
