---
name: browser
description: Opens a web page in a browser, clicks and types in it, and takes pictures. Use it for anything on a web page.
---
`scripts/page.py`, in this skill's folder, opens an address in headless Chromium, runs your steps, then
prints the page's address, title, visible text, console errors and failed requests, and saves a picture:

```bash
python3 <this skill's folder>/scripts/page.py http://localhost:3000 --picture /workspace/cart.png <<'STEPS'
page.get_by_label("Quantity").fill("2")
page.get_by_role("button", name="Add to cart").click()
page.get_by_text("Added").wait_for()
STEPS
```

- The steps are Python with Playwright's `page`. Leave them out to only look. `print` what you need.
- Each run is a new browser with nothing kept, so repeat the steps that lead to where you want to be.
- Find things by what a person reads: `get_by_role`, `get_by_label`, `get_by_text`. A step that finds
  nothing fails after 10 seconds, and the page is printed as it was then.
- Look at the picture with your read tool. For a phone's size, add `--size 390x844`.
- To start an app, run it in the background and wait for it:
  `(npm start >/tmp/app.log 2>&1 &) ; curl -s --retry 30 --retry-delay 1 --retry-connrefused -o /dev/null http://localhost:3000`
