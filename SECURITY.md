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
