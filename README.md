# guttu

**See what a website or JavaScript app does, with proof.**

*Guttu* (గుట్టు) is Telugu for "secret".

Give it a web address or a folder. It reads the JavaScript, without running it,
and tells you which servers the code talks to, what it saves in the browser,
which device features it uses, and more. Every line comes with the exact file,
line and column, so you can check it yourself.

## Use it

You need [Node.js](https://nodejs.org) 24.2 or newer.

```bash
git clone https://github.com/chintadamanojkumar/guttu.git
cd guttu
npm install
node guttu.mjs https://example.com
node guttu.mjs ./my-app
node guttu.mjs ./my-app --json
```

## Example

For a file `demo.js` with this code:

```js
const id = 7;
fetch(`/api/users/${id}`, { method: "POST" });
localStorage.setItem("theme", "dark");
navigator.mediaDevices.getUserMedia({ video: true });
```

`node guttu.mjs demo.js` prints:

```text
guttu: demo.js
Read 1 file(s), 1 KB. None of the code was run.

TALKS TO SERVERS (1)
  POST /api/users/${id}
      proof: demo.js:2:1  fetch(`/api/users/${id}`, { method: "POST" })

REMEMBERS THINGS IN THE BROWSER (1)
  localStorage: saves "theme"
      proof: demo.js:3:1  localStorage.setItem("theme", "dark")

USES DEVICE FEATURES (1)
  camera
      proof: demo.js:4:1  navigator.mediaDevices.getUserMedia({ video: true })

This shows what the code can do, not what it did. Server code and code loaded later are not visible.
```

`${id}` means the real value is only known when the app runs.

## What it cannot do

- It reads plain JavaScript and HTML. TypeScript, JSX, Vue and Svelte source
  files are listed as unread, so point it at the built app instead.
- It finds direct calls such as `fetch(...)`. Calls hidden behind an app's own
  helper function show up once, inside that helper.
- "Probably uses" is a guess from text in the code. Everything else is a real
  call found in the code.
- It does not log in to sites, and some sites block automatic visits.
- On a website it reads up to 100 script files, each up to 5 MB.

## Tests

```bash
npm test
```

## Licence

[MIT](LICENSE), copyright (c) 2026 chintadamanojkumar. You may use, change and
share this code, as long as you keep the copyright and licence text.

The JavaScript parser, [acorn](https://github.com/acornjs/acorn), is a separate
MIT-licensed package by its own authors. npm downloads it when you install; its
code is not in this repository.
