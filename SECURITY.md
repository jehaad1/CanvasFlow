# Security policy

## Supported versions

Only the latest 3.x release gets security fixes. The 2.x line (the old `<canvas>` library) is no longer maintained.

## Reporting a vulnerability

Please report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Don't
open a public issue. Tell us the version, the entry point (`canvasflow`, `canvasflow/dom`, `canvasflow/server`...), and the
smallest input or steps that show the problem. You can expect a first answer within a week.

## What CanvasFlow treats as untrusted

Documents, pasted and dropped content, plugin manifests and shape specs, and every message from a collaboration peer are
untrusted. Colors are allow-listed, numbers are checked before they reach markup, and URLs are limited to safe schemes. HTML is
parsed in an inert document and never injected, and nothing is evaluated as code. Values that arrive over sync are capped in
depth and size, and keys such as `__proto__` and `constructor` are refused.

The relay server (`canvasflow/server`, `canvasflow-server`) limits message size, room size, the number of rooms, clients per
room and the message rate per connection. It can also check origins and authorize connections. In production, put it behind TLS
(`wss://`) and an `authorize` check: without one, anyone who knows a room name can join it. A peer in a room can do anything an
editor can (edit, delete, and push the shared clock to its limit, after which ties between later writes are settled by their
content), so keeping untrusted peers out of rooms is the job of `authorize`.

## A Content Security Policy for your page

CanvasFlow needs no inline script and no `eval`. This policy runs the default UI, export and collaboration:

```
default-src 'none';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: https:;
font-src 'self' data:;
connect-src 'self' https: wss://relay.example.com;
frame-src https:;
base-uri 'none'; form-action 'none'; object-src 'none'
```

- `style-src 'unsafe-inline'` is required: the library adds its style sheets as `<style>` elements and positions things with inline
  styles. Styles never come from a document.
- `img-src data: blob:` is for pasted images and the PNG export. `https:` lets a board show pictures by address, which also tells
  that server who opened the board. Leave it out, or name your own asset host, if boards come from people you don't trust.
- `connect-src` needs your relay (or Convex deployment). Its `https:` lets an export embed pictures that live at an address; name
  your asset host instead when you have one.
- `frame-src https:` is only for embed shapes. Name the sites you allow, or use `'none'`: an embed then stays empty.

`e2e/csp.spec.ts` runs the default UI under this policy in Chromium, Firefox and WebKit.
