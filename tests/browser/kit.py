"""Shared pieces for the browser tests, which drive the real app in Chromium."""
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Process:
    """A Node script that is running until the `with` block ends."""

    def __init__(self, *args, ready=None, env=None):
        self.args, self.ready, self.env = args, ready, env or {}
        self.output = ''

    def __enter__(self):
        self.child = subprocess.Popen(
            ['node', *self.args], cwd=ROOT, env={**os.environ, **self.env},
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf8')
        while self.ready not in self.output:
            line = self.child.stdout.readline()
            if not line:
                raise RuntimeError(f'{self.args} stopped early: {self.output}')
            self.output += line
        return self

    def read_until(self, pattern):
        while not re.search(pattern, self.output):
            self.output += self.child.stdout.readline()
        return re.search(pattern, self.output)

    def __exit__(self, *_):
        self.child.terminate()
        self.child.wait(10)


def wait_for(check, seconds=15, what='that'):
    end = time.time() + seconds
    while time.time() < end:
        if check():
            return
        time.sleep(0.15)
    raise AssertionError(f'{what} did not happen within {seconds} seconds')


class Till:
    """One browser tab, with the steps staff take."""

    def __init__(self, page, url):
        self.page, self.url, self.errors = page, url, []
        page.set_default_timeout(8000)
        page.on('pageerror', lambda e: self.errors.append(f'page error: {e}'))
        page.on('console', lambda m: self.errors.append(f'console: {m.text}')
                if m.type == 'error' and 'Failed to load resource' not in m.text
                and 'ERR_' not in m.text else None)
        page.add_init_script('window.printed = 0; window.print = () => { window.printed += 1; };')

    def install(self):
        self.page.goto(self.url)
        self.pin = self.page.locator('.pin-shown').inner_text().strip()
        self.page.get_by_label('Start with the practice menu instead, for training staff').check()
        self.page.get_by_role('button', name='I have written it down').click()
        self.sign_in(self.pin)

    def sign_in(self, pin, name=None):
        if name:
            self.page.locator('.staff button', has_text=name).first.click()
        self.page.get_by_label('PIN', exact=True).fill(pin)
        self.page.get_by_role('button', name='Sign in').click()
        self.page.locator('.topbar').wait_for()
        self.idle()

    def idle(self):
        # wait_for_function needs eval, which the app's security policy blocks.
        self.page.locator('.busy').wait_for(state='detached')

    def go(self, path):
        self.page.evaluate('p => { location.hash = p; }', path)
        self.page.wait_for_timeout(250)
        self.idle()

    def click(self, name, exact=True, within=None):
        (within or self.page).get_by_role('button', name=name, exact=exact).last.click()
        self.idle()

    def dish(self, name):
        self.page.locator('.item', has_text=re.compile(f'^{re.escape(name)}$')).click()

    def table(self, name):
        self.page.locator('.tile', has=self.page.locator('.face span', has_text=re.compile(f'^{name}$')))\
            .first.locator('.face').click()
        # On a phone the bill is on another tab, so it is there but not showing.
        self.page.locator('.cart-actions').wait_for(state='attached')

    def tile(self, name):
        return self.page.locator('.tile', has=self.page.locator('.face span', has_text=re.compile(f'^{name}$')))

    def total(self):
        return self.page.locator('.totals .sum b').inner_text()

    def total_is(self, wanted):
        wait_for(lambda: self.total() == wanted, 5, f'total {wanted} (it is {self.total()})')

    def dialog(self):
        return self.page.locator('dialog.dialog').last

    def approve(self, reason=None):
        box = self.dialog()
        if reason and box.locator('textarea').count():
            box.locator('textarea').fill(reason)
        if box.locator('input[type=password]').count():
            box.locator('input[type=password]').fill(self.pin)
        self.click('Approve')


def fits(page):
    """Anything that pushes the page sideways or spills out of its parent."""
    return page.evaluate('''() => {
      const bad = [];
      if (document.documentElement.scrollWidth > innerWidth) bad.push('page ' + document.documentElement.scrollWidth);
      const scrolls = (n) => { for (; n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n); if (/(auto|scroll|hidden)/.test(s.overflowX)) return true; } return false; };
      for (const n of document.querySelectorAll('#app *, dialog *')) {
        const r = n.getBoundingClientRect();
        if (!r.width || n.closest('.hidden, svg')) continue;
        if ((r.right > innerWidth + 1 || r.left < -1) && !scrolls(n.parentElement)) {
          bad.push(`${n.tagName}.${n.className} ${Math.round(r.left)}-${Math.round(r.right)}`);
        }
      }
      for (const n of document.querySelectorAll('.view, .dialog-body, .cart, .shell')) {
        if (n.scrollWidth > n.clientWidth + 1) bad.push(`${n.className} scrolls sideways ${n.scrollWidth}/${n.clientWidth}`);
      }
      return bad.slice(0, 6);
    }''')


def run(tests):
    wanted = sys.argv[1:]
    failed = 0
    for test in tests:
        if wanted and not any(w in test.__name__ for w in wanted):
            continue
        name = test.__name__.replace('_', ' ')
        try:
            test()
            print(f'  ok    {name}', flush=True)
        except Exception as error:  # noqa: BLE001 - report it and carry on
            failed += 1
            print(f'  FAIL  {name}\n        {str(error)[:900]}', flush=True)
    print(f'\n{failed} failed' if failed else '\nAll browser tests passed')
    sys.exit(1 if failed else 0)


def health(url):
    return urllib.request.urlopen(url, timeout=5).status == 200
