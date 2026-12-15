---
name: playwright-chromium-report
description: Write a Chromium bug report that a person can copy into the form at https://crbug.com/new, with a Puppeteer repro that needs no Playwright. Use when the root cause of a problem is in Chromium, or when asked to file a crbug.
user-invocable: true
---

# Chromium report

When the root cause is in Chromium, a person files the bug at https://crbug.com/new. You cannot file
it. Give the person a template that they can copy into the form field by field. In a GitHub comment,
put the template into a closed `<details>`. Use the fields of the form, in its order, and nothing
else:

| Field | What to write |
|---|---|
| Category | The category of the form. A problem with CDP is "Developer Tools". |
| Operating System | Where you reproduced it, such as `Linux`. |
| Channel | `Not sure` for the Chromium build of Playwright. Else `Stable`, `Beta`, `Dev` or `Canary`. |
| Chrome version | The version of the browser that you ran, such as `156.0.0.0`. |
| Summary | One line of at most 100 characters. Name the API or the feature and the wrong result, such as "Page.captureScreenshot(captureBeyondViewport=true) loses forced-colors text". |
| Steps to reproduce | At most 5000 characters: a few numbered steps, with the script in full; see below. |
| Problem | At most 5000 characters: what happens, what you expected, and why it is wrong. |
| Did this work before? | `Yes`, `No` or `Not sure`. With `Yes`, the last good version and the first bad version. Say `Yes` only when you ran both versions. |

A regression is what the Chromium team looks for first, so make it stand out. Write each field as
its own paragraph, with the name of the field in bold. Markdown joins lines that have no empty line
between them, so write the versions as a list:

```markdown
**Did this work before?** Yes

- **Last good version:** 156.0.8078.4
- **First bad version:** 158.0.8127.18
```

When it is a regression, say so in the first sentence of the problem too, with both versions.

Rules for the text:

- **No Playwright.** The Chromium team does not run Playwright. Run the repro without Playwright
  before you post it.
- **Puppeteer first.** Write the repro as one Puppeteer script. This is the best form by far:
  `puppeteer.launch()` starts the browser, so the reader runs one file and sees the bug. Use the API
  of Puppeteer where it has one. For the rest, add CDP commands through `page.createCDPSession()`,
  only as many as the bug needs, with the result that matters as a comment:

  ```js
  const session = await page.createCDPSession();
  await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); // text is black
  ```

  Pass the flags of the browser in `args` of `puppeteer.launch()`.
- **Then a script that starts the browser itself.** In the extreme case where you cannot use
  Puppeteer, such as when the bug does not reproduce through it, keep the repro as one file: a Node
  script with no dependencies that starts the browser with `child_process.spawn()`, connects to its
  CDP endpoint and sends the commands. Say in the steps why the script does not use Puppeteer. Give
  the script a small `send` helper, and write one command on a line:
  `await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); // text is black`
- **Do not start the browser by hand.** Steps that tell the reader to start the browser, connect to
  it and send commands are much worse than a script: they are long, and each of them can go wrong.
  Use them only when neither script can show the bug, and say so in the steps. Write the CDP
  commands in the same `send` notation. Do not write a command as a step in prose, and do not write
  the protocol messages as JSON.
- **Short steps.** The script in full as one step, with the command that runs it, then what to look
  at. The script starts the browser, so there is no step for that.
- **Self-contained.** Put the HTML and the commands into the steps. Do not link to the Playwright
  issue for the repro; link it only as the place where the bug was found.
- **Markdown.** The steps and the problem are markdown. Put the script and the HTML into fenced
  code blocks, and name APIs in backticks. Keep it simple: no tables, no headers, no `<details>`.
- **Facts only.** Leave out the triage of Playwright and the fix in Playwright.

Leave "Send a Chrome feedback report" as `No`.
