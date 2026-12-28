"""Opens a page, runs the Playwright steps given on standard input, and prints what a person would see."""

import argparse
import sys
import traceback

from playwright.sync_api import sync_playwright

TEXT_CHARACTERS = 6000

parser = argparse.ArgumentParser()
parser.add_argument("address")
parser.add_argument("--picture", default="/workspace/page.png")
parser.add_argument("--size", default="1280x800")
options = parser.parse_args()
steps = "" if sys.stdin.isatty() else sys.stdin.read()
width, height = map(int, options.size.split("x"))

problems = []
failed = False
with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page(viewport={"width": width, "height": height})
    page.set_default_timeout(10_000)
    page.on("console", lambda message: message.type == "error" and problems.append(f"console: {message.text}"))
    page.on("pageerror", lambda error: problems.append(f"script error: {error}"))
    page.on("requestfailed", lambda request: problems.append(f"request failed: {request.method} {request.url} {request.failure}"))
    page.on("response", lambda response: response.status >= 400 and problems.append(f"{response.status}: {response.request.method} {response.url}"))
    page.on("dialog", lambda dialog: (print(f"The page showed a {dialog.type}: {dialog.message}"), dialog.accept()))
    try:
        page.goto(options.address)
        exec(compile(steps, "steps", "exec"), {"page": page, "browser": browser})
    except Exception as error:
        failed = True
        line = next((frame.lineno for frame in traceback.extract_tb(error.__traceback__) if frame.filename == "steps"), None)
        print(f"{f'Line {line} of the steps' if line else 'Opening the page'} failed: {error}\n")
    page.wait_for_timeout(500)
    text = page.inner_text("body")
    print(f"Address: {page.url}\nTitle: {page.title()}\n\n{text[:TEXT_CHARACTERS]}")
    if len(text) > TEXT_CHARACTERS:
        print(f"[{len(text) - TEXT_CHARACTERS} more characters]")
    print("\n" + ("\n".join(dict.fromkeys(problems)) or "No console errors or failed requests"))
    page.screenshot(path=options.picture)
    print(f"Picture: {options.picture}")
    browser.close()
sys.exit(1 if failed else 0)
