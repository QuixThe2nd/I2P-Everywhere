# I2P Everywhere

A Firefox add-on that opens the I2P version of a website when the site advertises one.

**[Install from Firefox Add-ons](https://addons.mozilla.org/firefox/addon/i2p-everywhere/)**

## How it works

Sites can announce their `.i2p` address with an `I2P-Location` header or meta tag. When you open an HTTPS page that has one, the add-on sends the tab to that address. Pages without one load as normal.

This is a proposal modelled on Tor's [`Onion-Location`](https://community.torproject.org/onion-services/advanced/onion-location/), not an adopted standard, so very few sites support it so far.

Click the toolbar button to turn redirects on or off (version 1.1 and later). Your choice is remembered after a browser restart.

## Add it to your site

Send this header:

```
I2P-Location: http://yoursite.i2p/
```

Or add this tag to the page:

```html
<meta http-equiv="I2P-Location" content="http://yoursite.i2p/">
```

The page must be served over HTTPS.

## Before you install

Firefox must already be set up to open `.i2p` sites through an I2P router. The add-on does not include I2P.

This does *not* provide good privacy guarantees: the normal site is contacted first, before the redirect. Instead, it:

- Normalizes I2P usage, so it is less of an oddity for anyone looking at network traffic
- Makes hidden eepsites available in your regular browser

## You might also like

- [NoJS on I2P](https://addons.mozilla.org/firefox/addon/nojs-on-i2p/) ([source](https://github.com/QuixThe2nd/NoJS-on-I2P)): blocks JavaScript on `.i2p` sites, except the ones you allow.
- [Onion Everywhere](https://addons.mozilla.org/firefox/addon/onion-redirect/) ([source](https://github.com/QuixThe2nd/onion-everywhere)): opens the Tor version of a site when it offers one.
- [Domain Redirector](https://addons.mozilla.org/firefox/addon/domain-redirector/): send any domain to another one with your own rules.

## Credits

Based on [Onion Everywhere](https://github.com/QuixThe2nd/onion-everywhere), which was forked from [daurnimator/onion-everywhere](https://github.com/daurnimator/onion-everywhere) and inspired by [sanpi/onion-everywhere](https://gitlab.com/sanpi/onion-everywhere).
