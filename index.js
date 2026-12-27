'use strict';

var browser = typeof browser !== 'undefined' ? browser : chrome;
var enableRedirect = true;
// Until the saved choice has loaded, enableRedirect is only the default and must not be acted on
var stateLoaded = false;
var toggleOnLoad = false;
var lastSave = Promise.resolve();

function validate_i2p_host(hostname) {
	if (!/[^.]\.i2p$/.test(hostname))
		// I2P addresses dont follow a format due to their DNS address book system, so this is the only real validation I can think of
		throw new URIError('not an i2p host:' + hostname);
}

function i2p_redirect(details) {
	// If disabled, don't care to redirect
	if (stateLoaded && !enableRedirect) return;

	var i2p_location_header = details.responseHeaders.find(function (header) {
		return header['name'].toLowerCase() == 'i2p-location';
	});
	if (i2p_location_header === void 0) return;

	// Hold the page until the saved choice is known
	if (!stateLoaded) {
		return stateReady.then(function () {
			return i2p_redirect(details);
		});
	}

	var i2p_location;
	try {
		i2p_location = new URL(i2p_location_header.value);
	} catch (e) {
		console.log('Invalid i2p-Location uri: not a URL:', i2p_location_header.value);
		return;
	}

	// The i2p-Location value must be a valid URL with http: or https: protocol and a .i2p hostname.
	if (i2p_location.protocol !== 'http:' && i2p_location.protocol !== 'https:') {
		console.log('Invalid i2p-Location uri: unexpected scheme:', i2p_location.protocol);
		return;
	}

	try {
		validate_i2p_host(i2p_location.hostname);
	} catch (e) {
		console.log('Invalid i2p-Location uri:' + e.message);
		return;
	}

	// The webpage defining the i2p-Location header must be served over HTTPS.
	var old_location = new URL(details.url);
	if (old_location.protocol !== 'https:') {
		console.log('Ignoring i2p-Location: not served over HTTPS');
		return;
	}

	// The webpage defining the i2p-Location header must not be an i2p site.
	if (old_location.hostname.endsWith('.i2p')) {
		console.log('Ignoring i2p-Location uri: already an i2p host:', old_location.hostname);
		return;
	}

	console.log('Redirecting to i2p-Location: ', i2p_location.href);
	return {
		redirectUrl: i2p_location.href
	};
}

browser.webRequest.onHeadersReceived.addListener(
	i2p_redirect,
	// Only the page itself: an image, script or frame with the header stays where it is
	{urls: ['<all_urls>'], types: ['main_frame']},
	['blocking', 'responseHeaders']
);

browser.runtime.onMessage.addListener(function (message, sender, sendResponse) {
	if (message.type === 'I2P_LOCATION_FOUND') {
		const details = {
			url: sender.tab.url,
			responseHeaders: [{name: 'i2p-Location', value: message.i2pLocation}]
		};
		// i2p_redirect returns a promise while the saved choice is loading
		Promise.resolve(i2p_redirect(details)).then(async function (redirect) {
			if (!redirect) return;
			// The tab may have moved on to another site or closed in the meantime
			const tab = await browser.tabs.get(sender.tab.id);
			if (new URL(tab.url).origin !== new URL(details.url).origin) return;
			await browser.tabs.update(tab.id, {url: redirect.redirectUrl});
		}).catch(function (e) {
			console.log('Could not redirect the tab:', e.message);
		});
	}
});

// Make sure correct icon and title (toolbar button tooltip) is shown
function updateIcon() {
	const state = enableRedirect ? 'enabled' : 'disabled';
	browser.browserAction.setIcon({
		path: {
			19: 'icons/icon-' + state + '-19.png',
			38: 'icons/icon-' + state + '-38.png'
		}
	});
	browser.browserAction.setTitle({
		// Screen readers can see the title
		title: 'I2P Everywhere\n(' + (enableRedirect ? 'Enabled' : 'Disabled') + ' - Click to toggle)'
	});
}

async function loadState() {
	try {
		const saved = await browser.storage.local.get('enableRedirect');
		// Enabled unless the user turned it off
		enableRedirect = saved.enableRedirect !== false;
	} catch (e) {
		console.error('Could not load the saved choice, redirects are enabled:', e);
	}
	stateLoaded = true;

	if (toggleOnLoad) {
		toggle();
	} else {
		updateIcon();
	}
}

function saveState() {
	// One write at a time, so an older write can't finish last and overwrite a newer choice
	lastSave = lastSave.then(function () {
		return browser.storage.local.set({enableRedirect: enableRedirect});
	}).catch(function (e) {
		console.error('Could not save the choice:', e);
	});
}

function toggle() {
	enableRedirect = !enableRedirect;
	updateIcon();
	saveState();
}

// On toolbar button click
browser.browserAction.onClicked.addListener(function (tab) {
	if (stateLoaded) {
		toggle();
	} else {
		// Applied to the saved choice as soon as it has loaded
		toggleOnLoad = !toggleOnLoad;
	}
});

// Show proper icon and title once the saved choice is known
var stateReady = loadState();
