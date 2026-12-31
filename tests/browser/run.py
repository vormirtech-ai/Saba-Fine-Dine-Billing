"""
Browser tests. They check what exists only in a browser: the screens, IndexedDB,
reloads, tabs, offline loading and layout.

    pip install playwright && playwright install chromium
    python tests/browser/run.py            everything
    python tests/browser/run.py layout     tests with "layout" in their name
"""
import contextlib
import os
import re
import shutil
import tempfile

from playwright.sync_api import sync_playwright

from kit import Process, Till, fits, free_port, run, wait_for

play = None
chrome = None
# The database this app keeps its records in.
STORE = 'saba-billing-3e7a'


@contextlib.contextmanager
def site():
    port = free_port()
    with Process('tools/serve.mjs', ready='is at http', env={'PORT': str(port)}):
        yield f'http://localhost:{port}/'


@contextlib.contextmanager
def till(url=None, install=True, **options):
    """A till in a browser of its own, which must finish with no page errors."""
    options.setdefault('viewport', {'width': 1366, 'height': 720})
    with (contextlib.nullcontext(url) if url else site()) as address:
        context = chrome.new_context(**options)
        t = Till(context.new_page(), address)
        if install:
            t.install()
        yield t
        assert not t.errors, t.errors
        context.close()


def records(page, kind=None):
    """Reads IndexedDB directly, to check what was really saved."""
    rows = page.evaluate('''() => new Promise((done) => {
      const open = indexedDB.open('saba-billing-3e7a');
      open.onsuccess = () => {
        const all = open.result.transaction('records').objectStore('records').getAll();
        all.onsuccess = () => { open.result.close(); done(all.result); };
      };
    })''')
    return [r['doc'] for r in rows if kind in (None, r['kind'])]


def outbox(page):
    return page.evaluate('''() => new Promise((done) => {
      const open = indexedDB.open('saba-billing-3e7a');
      open.onsuccess = () => {
        const all = open.result.transaction('outbox').objectStore('outbox').getAll();
        all.onsuccess = () => { open.result.close(); done(all.result); };
      };
    })''')


def send_kot(t, table, *dishes):
    t.go('/tables')
    t.table(table)
    for dish in dishes:
        t.dish(dish)
    t.click('KOT')
    t.page.locator('.tables').wait_for()


def pickup(t, *dishes):
    t.go('/order?type=PICKUP')
    for dish in dishes:
        t.dish(dish)
    t.click('Save & Print')
    t.page.get_by_text('No Item Selected').wait_for()


# ---------------------------------------------------------------- the service


def a_table_goes_from_blank_to_settled():
    with till() as t:
        send_kot(t, '4', 'Rasmalai', 'Strawberry Mojito', 'Veg Burger')
        tile = t.tile('4')
        assert 'running-kot' in tile.get_attribute('class')
        assert '180.00' in tile.inner_text()
        # Elements on top of each other are invisible to every other kind of test.
        assert t.page.evaluate('''() => {
          const b = document.querySelector('.corner').getBoundingClientRect();
          return !!document.elementFromPoint(b.x + b.width / 2, b.bottom - 4)?.closest('.corner');
        }'''), 'the eye icon is cut off'
        t.table('4')
        assert t.total() == '0', 'a second KOT must start empty'
        t.dish('Green Salad')
        t.click('KOT')
        wait_for(lambda: '250.00' in t.tile('4').inner_text(), what='adding to the table')
        t.tile('4').locator('.corner').click()
        t.page.locator('.kot-title', has_text='KOT - 2').wait_for()
        t.click('Save & Print')
        wait_for(lambda: 'printed' in (t.tile('4').get_attribute('class') or ''), what='the green tile')
        assert t.page.evaluate('printed') == 1
        assert 'Grand Total' in t.page.locator('#print').text_content()
        t.tile('4').locator('.corner').click()
        t.dialog().get_by_label('Customer Paid').fill('500')
        assert '250.00' in t.dialog().inner_text()
        t.click('Settle & Save')
        t.page.get_by_text('Return ₹250.00').wait_for()
        t.click('OK')
        assert t.tile('4').get_attribute('class').strip() == 'tile'


def removing_a_sent_dish_asks_why_then_for_a_manager():
    with till() as t:
        send_kot(t, '4', 'Rasmalai', 'Green Salad')
        t.tile('4').locator('.corner').click()
        t.page.get_by_label('Remove Green Salad').click()
        assert t.dialog().get_by_role('heading').inner_text() == 'Delete Green Salad'
        t.click('Save')
        assert 'Enter reason' in t.dialog().inner_text()
        t.dialog().locator('textarea').fill('Not ordered')
        t.click('Save')
        t.page.get_by_text('Are you sure you want to delete this?').wait_for()
        t.click('OK')
        t.page.get_by_label('Remove Green Salad').wait_for(state='detached')
        t.total_is('25')


def a_biller_must_get_a_manager_pin():
    with till() as t:
        t.go('/module/users')
        t.click('+ Add Staff')
        t.dialog().get_by_label('Name').fill('Asha')
        t.dialog().get_by_label('Role').select_option('biller')
        t.click('Save')
        t.page.get_by_role('row', name='Asha').get_by_role('button', name='Set PIN').click()
        t.dialog().get_by_label('New PIN').fill('5937')
        t.dialog().get_by_label('Type it again').fill('5937')
        t.click('Save')
        t.page.get_by_role('row', name='Asha').get_by_text('Yes').wait_for()
        t.click('Logout')
        t.sign_in('5937', 'Asha')
        t.go('/report/sales')
        assert t.page.url.endswith('#/tables'), 'a biller must not open reports'
        send_kot(t, '4', 'Rasmalai', 'Green Salad')
        t.tile('4').locator('.corner').click()
        t.page.get_by_label('Remove Green Salad').click()
        t.dialog().locator('textarea').fill('Not ordered')
        t.click('Save')
        t.click('OK')
        t.page.get_by_label('Manager PIN').wait_for()
        assert t.total() == '95', 'nothing may change before approval'
        t.approve('Not ordered')
        wait_for(lambda: t.total() == '25', what='the approved removal')


def pizza_limits_and_prices_match_the_video():
    with till() as t:
        t.table('3')
        t.page.locator('.group-pick select').select_option('pizza')
        shape = t.page.evaluate('''() => [document.querySelector('.order').getBoundingClientRect().bottom, innerHeight]''')
        assert abs(shape[0] - shape[1]) < 2, f'the order screen must fill the window: {shape}'
        t.dish('Choose Four Toppings')
        box = t.dialog()
        pick = lambda name: box.locator('.option > button:first-child', has_text=re.compile(f'^{name}')).click()
        box.locator('.sizes button', has_text='Medium').click()
        for name in ('Pan Base', 'Extra Toppings', 'Tomato', 'Capsicum', 'Mushroom'):
            pick(name)
        t.click('Save')
        t.page.get_by_text('You have to select min 4 addon(s) from group Choose Your Pizza Choices').wait_for()
        t.click('OK')
        pick('Jalapeno')
        pick('Red Paprika')
        t.page.get_by_text('You can select max 4 addon(s).').wait_for()
        t.click('OK')
        t.click('Save')
        t.page.get_by_text('min 1 addon(s) from group Choose Your Pizza Cheese').wait_for()
        t.click('OK')
        pick('Cheddar')
        assert '359.00' in box.inner_text(), box.locator('footer').inner_text()
        t.click('Save')
        t.total_is('359')


def short_codes_notes_and_open_items():
    with till() as t:
        t.table('7')
        code = t.page.get_by_label('Short Code')
        code.fill('ptk')
        code.press('Enter')
        t.total_is('249')
        code.fill('zzz')
        code.press('Enter')
        t.page.get_by_text('No dish has the short code').wait_for()
        t.page.get_by_label('Search Item').fill('pasta')
        assert t.page.locator('.item').count() == 3, t.page.locator('.item').all_inner_texts()
        t.dish('Tandoori Pasta')
        t.page.get_by_label('Search Item').fill('')
        t.page.get_by_role('button', name='Tandoori Pasta', exact=True).last.click()
        t.click('Spicy')
        t.click('Save')
        t.dish('Open Item')
        t.dialog().get_by_label('Item Name').fill('Decoration <b>')
        t.dialog().get_by_label('Price').fill('500')
        t.click('Save')
        t.dish('Water Bottle')
        t.dialog().get_by_label('Price').fill('20')
        t.click('Save')
        t.total_is('914')
        assert t.page.get_by_text('Decoration <b>').count() == 1, 'typed text must stay text'
        t.page.get_by_role('button', name='Order Comment').click()
        t.dialog().locator('textarea').fill('Serve together')
        t.click('Save')
        t.page.get_by_role('button', name='Number of Persons').click()
        t.page.get_by_label('Please Enter No. of Person').fill('4')
        t.page.get_by_label('Please Enter No. of Person').press('Tab')
        t.click('KOT')
        t.go('/live?tab=kot')
        card = t.page.locator('.kot').first
        card.wait_for()
        assert '[Note] Spicy' in card.inner_text() and 'Serve together' in card.inner_text()
        card.get_by_role('button', name='Food Is Ready').click()
        t.page.get_by_text('Ready to serve').wait_for()
        order = records(t.page, 'orders')[0]
        assert order['covers'] == 4 and order['kots'][0]['status'] == 'READY', order


def splitting_ten_ways_frees_the_table_only_at_the_end():
    with till() as t:
        t.table('14')
        t.dish('Masala Dosa')
        t.dish('Open Item')
        t.dialog().get_by_label('Item Name').fill('Party')
        t.dialog().get_by_label('Price').fill('3425')
        t.click('Save')
        t.click('KOT')
        t.page.locator('.tables').wait_for()
        t.tile('14').locator('.corner').click()
        t.click('Split')
        t.dialog().get_by_label('Number of portions').fill('10')
        t.click('Save')
        t.page.locator('.tables').wait_for()
        wait_for(lambda: t.tile('14').count() == 10, what='ten tiles')
        amounts = [float(re.search(r'₹([\d.]+)', x).group(1)) for x in t.tile('14').all_inner_texts()]
        assert sum(amounts) == 3525, amounts
        for left in range(9, -1, -1):
            t.tile('14').first.locator('.corner').click()
            t.click('Settle & Save')
            wait_for(lambda: t.page.locator('.tile.printed').count() == left, what=f'{left} bills left')
        assert t.tile('14').count() == 1


def a_due_needs_a_phone_and_part_payment_leaves_cash():
    with till() as t:
        t.go('/order?type=PICKUP')
        t.dish('Paneer Wrap')
        t.page.get_by_role('radio', name='Due').check()
        t.click('Save & Print')
        t.page.get_by_text('Customer phone is mandatory.').wait_for()
        t.click('OK')
        t.page.get_by_label('Mobile').fill('9000000001')
        t.page.get_by_label('Name', exact=True).fill('Asha')
        t.page.get_by_label('Name', exact=True).press('Tab')
        t.idle()
        t.click('Save & Print')
        t.page.get_by_text('No Item Selected').wait_for()
        t.go('/module/dues')
        t.page.get_by_role('row', name='Asha').get_by_text('100.00').wait_for()

        t.go('/tables')
        t.table('16')
        t.dish('Chilli Mushroom')
        t.dish('Rasmalai')
        t.page.get_by_role('radio', name='Part').check()
        t.click('Save')
        t.page.get_by_text('Part Payment Details').wait_for()
        t.page.get_by_role('tab', name='Other').click()
        t.page.get_by_label('Other Payment Type').select_option('Paytm')
        t.page.get_by_label('Captured Amount').fill('125')
        t.click('Save')
        t.page.get_by_text('₹100.00').wait_for()
        t.click('Settle & Save')
        t.page.locator('.tables').wait_for()
        paid = [o for o in records(t.page, 'orders') if o['tableName'] == '16'][0]['payments']
        assert [(p['method'], p['paise']) for p in paid] == [('OTHER', 12500), ('CASH', 10000)]


def discounts_are_shown_exactly_as_they_are_saved():
    with till() as t:
        t.table('14')
        t.dish('Open Item')
        t.dialog().get_by_label('Item Name').fill('Meal')
        t.dialog().get_by_label('Price').fill('352.50')
        t.click('Save')
        t.total_is('353')
        t.page.get_by_label('Bill summary').click()
        t.click('More')
        t.dialog().get_by_label('Reason').fill('Friend')
        t.dialog().get_by_label('Discount', exact=True).fill('15')
        t.click('Save')
        wait_for(lambda: t.total() == '300', what='the discount')
        assert '(52.88)' in t.page.locator('.summary').inner_text()
        t.click('Save')
        # Over the limit, so even the Admin gives a reason when it is saved.
        t.approve('Friend')
        t.page.locator('.tables').wait_for()
        assert '300.00' in t.tile('14').inner_text()


def cancelling_needs_a_password_and_keeps_the_bill():
    with till() as t:
        pickup(t, 'Rasmalai')
        t.go('/orders')
        row = t.page.locator('tbody tr').first
        assert 'printed' in row.get_attribute('class')
        row.get_by_role('button', name='Cancel').click()
        form = t.page.locator('.cancel-form')
        form.locator('input').fill('0000')
        form.locator('textarea').fill('Same bill twice')
        t.click('Submit')
        t.page.get_by_text('does not belong to anybody').wait_for()
        t.click('Approve' if t.page.get_by_label('Manager PIN').count() else 'OK')
        if t.page.get_by_label('Manager PIN').count():
            t.click('Cancel', within=t.dialog())
        form.locator('input').fill(t.pin)
        t.click('Submit')
        wait_for(lambda: 'cancelled' in (t.page.locator('tbody tr').first.get_attribute('class') or ''), what='the orange row')
        assert t.page.locator('tbody tr').first.get_by_role('button', name='Cancel').count() == 0


def held_orders_come_back_as_they_were():
    with till() as t:
        t.table('5')
        t.dish('Rasmalai')
        t.dish('Veg Burger')
        t.click('Hold')
        t.page.locator('.tables').wait_for()
        assert t.tile('5').get_attribute('class').strip() == 'tile', 'a held order does not take the table'
        t.go('/orders?tab=HELD')
        t.click('Resume')
        t.page.locator('.cart-line').first.wait_for()
        t.total_is('105')
        t.click('KOT')
        t.page.locator('.tables').wait_for()
        wait_for(lambda: '105.00' in t.tile('5').inner_text(), what='the resumed order')


def every_screen_opens_without_errors():
    with till() as t:
        pickup(t, 'Rasmalai')
        t.go('/config')
        labels = t.page.locator('.modules button').all_inner_texts()
        assert len(labels) >= 30, labels
        for label in labels:
            t.go('/config')
            t.click(label.strip())
            t.page.wait_for_timeout(200)
            assert t.page.locator('.page, .dialog').count(), label
            assert 'could not be loaded' not in t.page.locator('body').inner_text(), label
            t.page.keyboard.press('Escape')
            t.page.locator('dialog').wait_for(state='detached')
        for name in ('category', 'item', 'sales', 'order', 'executive', 'employee', 'group', 'variation', 'cover', 'tip', 'counter'):
            t.go(f'/report/{name}')
            t.page.get_by_role('button', name='Export Excel').wait_for()
        t.go('/dashboard')
        t.page.get_by_text('Total Sales - 1 Orders').wait_for()
        for tab in ('Recipes', 'History'):
            t.go('/module/inventory')
            t.page.get_by_role('tab', name=tab).click()
        for tab in ('Categories', 'Menus', 'Add-ons', 'Menu Uploading'):
            t.go('/module/menu')
            t.page.get_by_role('tab', name=tab).click()
            t.page.wait_for_timeout(150)


def the_day_can_be_closed():
    with till() as t:
        t.go('/order?type=PICKUP')
        t.dish('Veg Burger')
        t.page.get_by_label("It's Paid").check()
        t.click('Save')
        t.page.get_by_text('No Item Selected').wait_for()
        t.go('/module/dayend')
        t.click('Close the day')
        t.dialog().get_by_label('Cash in the drawer').fill('1000')
        t.dialog().get_by_label('Cash counted now').fill('1079')
        t.dialog().locator('footer button').last.click()
        t.page.get_by_text('₹1.00 less than expected').wait_for()
        t.click('OK')
        t.go('/orders')
        assert t.page.locator('tbody tr').first.get_by_role('button', name='Cancel').count() == 0


# ------------------------------------------------------------------- storage


def everything_survives_closing_the_tab():
    with till() as t:
        send_kot(t, '4', 'Rasmalai')
        t.go('/module/cash')
        t.click('+ Cash Top-Up')
        t.dialog().get_by_label('Amount').fill('100')
        t.dialog().get_by_label('Reason').fill('Change')
        t.click('Save')
        before = {(r.get('id')) for r in records(t.page)}
        context = t.page.context
        t.page.close()
        t.page = context.new_page()
        t.page.goto(t.url)
        t.page.locator('.tables').wait_for()  # still signed in
        assert '25.00' in t.tile('4').inner_text()
        assert before <= {r.get('id') for r in records(t.page)}
        assert len(records(t.page, 'cash')) == 1


def two_tabs_share_one_till_and_two_browsers_do_not():
    with site() as url, till(url) as a:
        second = Till(a.page.context.new_page(), url)
        second.page.goto(url)
        second.page.locator('.tables').wait_for()
        send_kot(a, '4', 'Rasmalai')
        wait_for(lambda: '25.00' in second.tile('4').inner_text(), what='the other tab updating')
        send_kot(second, '5', 'Veg Burger')
        wait_for(lambda: '80.00' in a.tile('5').inner_text(), what='the first tab updating')
        for t in (a, second):
            pickup(t, 'Rasmalai')
        numbers = [o['bill']['text'] for o in records(a.page, 'orders') if o.get('bill')]
        assert len(numbers) == len(set(numbers)) == 2, numbers
        assert not second.errors, second.errors
        with till(url, install=False) as other:
            other.page.goto(url)
            other.page.get_by_text('Set up this till').wait_for()


def five_edits_wait_as_one_entry():
    with till() as t:
        send_kot(t, '4', 'Rasmalai')
        for dish in ('Veg Burger', 'Green Salad', 'Rasmalai', 'Masala Dosa'):
            send_kot(t, '4', dish)
        order = records(t.page, 'orders')
        assert len(order) == 1 and len(order[0]['kots']) == 5
        assert len([e for e in outbox(t.page) if e['id'] == order[0]['id']]) == 1


def a_half_cleared_till_is_never_set_up_again():
    with till() as t:
        send_kot(t, '4', 'Rasmalai')
        t.page.evaluate('''() => new Promise((done) => {
          const open = indexedDB.open('saba-billing-3e7a');
          open.onsuccess = () => {
            const tx = open.result.transaction('records', 'readwrite');
            const store = tx.objectStore('records');
            const all = store.getAll();
            all.onsuccess = () => { for (const r of all.result) {
              if (['users', 'settings', 'device', 'secrets', 'sessions'].includes(r.kind)) store.delete([r.kind, r.id]);
            } };
            tx.oncomplete = () => { open.result.close(); done(); };
          };
        })''')
        t.page.reload()
        t.page.get_by_text('I have written it down').click()
        t.page.get_by_text('already holds a restaurant').wait_for()
        assert len(records(t.page, 'orders')) == 1


def it_opens_and_takes_orders_with_no_internet():
    with till() as t:
        t.page.evaluate('navigator.serviceWorker.ready.then(() => true)')
        t.page.reload()
        t.page.locator('.tables').wait_for()
        t.page.context.set_offline(True)
        t.page.reload()
        t.page.locator('.tables').wait_for()
        send_kot(t, '4', 'Rasmalai')
        assert '25.00' in t.tile('4').inner_text()
        t.page.context.set_offline(False)


def a_backup_file_restores_the_till():
    with till() as t:
        pickup(t, 'Rasmalai')
        t.go('/module/backup')
        with t.page.expect_download() as first:
            t.click('Save backup file')
        path = first.value.path()
        assert 'pbkdf2' not in open(path, encoding='utf8').read(), 'no PIN hash may be in a backup'
        pickup(t, 'Veg Burger')
        t.go('/module/backup')
        t.page.get_by_label('Backup file').set_input_files(str(path))
        t.click('Restore')
        with t.page.expect_download():
            t.click('Restore', within=t.dialog())
        t.click('Yes, restore now')
        t.sign_in(t.pin)
        assert len(records(t.page, 'orders')) == 1


# ------------------------------------------------- sharing an address with other apps
#
# Every GitHub Pages site on one account has the same address, so they all share
# one set of browser storage. Version 3.0.0 called its database "saba", and so
# did other apps there. The tests always began with an empty browser, so none of
# them noticed.


def other_app(page, version, stores=('kv',)):
    """Does what another app would do: opens "saba" its own way and saves a record."""
    page.evaluate("""([version, stores]) => new Promise((done, fail) => {
      const open = indexedDB.open('saba', version);
      open.onupgradeneeded = () => {
        for (const s of stores) {
          if (!open.result.objectStoreNames.contains(s)) open.result.createObjectStore(s, { keyPath: 'id' });
        }
      };
      open.onerror = () => fail(open.error);
      open.onblocked = () => fail(new Error('blocked'));
      // An error thrown in here would not reject the promise, and the test would hang.
      open.onsuccess = () => {
        try {
          const tx = open.result.transaction(stores[0], 'readwrite');
          tx.objectStore(stores[0]).put({ id: 'theirs', value: 'keep me' });
          tx.oncomplete = () => { open.result.close(); done(); };
        } catch (error) { open.result.close(); fail(error); }
      };
    })""", [version, list(stores)])


def look_at(page, name):
    """The version and contents of a database, or None. Never creates one."""
    return page.evaluate("""async (name) => {
      const found = (await indexedDB.databases()).find((d) => d.name === name);
      if (!found) return null;
      return new Promise((done, fail) => {
        const open = indexedDB.open(name);
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const names = [...db.objectStoreNames];
          const out = { version: db.version, stores: {} };
          if (!names.length) { db.close(); done(out); return; }
          const tx = db.transaction(names);
          for (const s of names) {
            const all = tx.objectStore(s).getAll();
            all.onsuccess = () => { out.stores[s] = all.result; };
          }
          tx.oncomplete = () => { db.close(); done(out); };
        };
      });
    }""", name)


def use_old_version(page):
    """Runs the app with the storage code that version 3.0.0 published."""
    page.route('**/src/db/idb.js', lambda route: route.fulfill(
        path=os.path.join(os.path.dirname(__file__), 'idb-3.0.0.js'), content_type='text/javascript'))


def forget_sign_in(page):
    """Version 3.0.0 kept the sign-in under another name, so an update asks for the PIN."""
    page.evaluate("name => localStorage.removeItem(name + '.session')", STORE)


def it_starts_beside_other_apps_and_leaves_their_data_alone():
    with site() as url:
        for version in (1, 2, 7):
            with till(url, install=False) as t:
                # A plain file on the same address, so this happens before Saba runs.
                t.page.goto(url + 'manifest.webmanifest')
                other_app(t.page, version)
                t.page.evaluate("""async () => {
                  localStorage.setItem('saba.session', 'theirs');
                  await (await caches.open('saba-other-app')).put('/theirs', new Response('keep me'));
                }""")
                before = look_at(t.page, 'saba')
                t.install()
                send_kot(t, '4', 'Rasmalai')
                t.page.evaluate('navigator.serviceWorker.ready.then(() => true)')
                t.page.reload()
                t.page.locator('.tables').wait_for()
                assert '25.00' in t.tile('4').inner_text()
                assert look_at(t.page, 'saba') == before, f'changed another app at version {version}'
                assert t.page.evaluate("localStorage.getItem('saba.session')") == 'theirs'
                t.click('Logout')
                t.page.get_by_role('button', name='Sign in').wait_for()
                assert t.page.evaluate("localStorage.getItem('saba.session')") == 'theirs'
                assert 'saba-other-app' in t.page.evaluate('caches.keys()')


def another_app_still_works_when_it_is_opened_after_saba():
    with till() as t:
        send_kot(t, '4', 'Rasmalai')
        for version in (1, 2):
            other_app(t.page, version)
        assert look_at(t.page, 'saba')['stores'] == {'kv': [{'id': 'theirs', 'value': 'keep me'}]}
        t.page.reload()
        t.page.locator('.tables').wait_for()
        assert '25.00' in t.tile('4').inner_text()


def records_from_version_3_0_0_are_moved_not_lost():
    with till(install=False, service_workers='block') as t:
        use_old_version(t.page)
        t.install()
        send_kot(t, '4', 'Rasmalai')
        pickup(t, 'Veg Burger')
        old = look_at(t.page, 'saba')
        # A second tab is still running the old version when the new one opens.
        late = Till(t.page.context.new_page(), t.url)
        use_old_version(late.page)
        late.page.goto(t.url)
        late.page.locator('.tables').wait_for()
        late.page.unroute('**/src/db/idb.js')

        forget_sign_in(t.page)
        t.page.unroute('**/src/db/idb.js')
        t.page.goto(t.url)
        t.page.get_by_role('button', name='Sign in').wait_for()
        new = look_at(t.page, STORE)
        for store in ('records', 'outbox'):
            key = (lambda r: (r['kind'], r['id'])) if store == 'records' else (lambda r: r['key'])
            # Signing in changes only sessions and lockouts, so leave those out.
            rows = lambda db: sorted((r for r in db['stores'][store]
                                      if r.get('kind') not in ('sessions', 'attempts')), key=key)
            assert rows(new) == rows(old), f'{store} differ'
        # Left behind, this would break other apps that use the name "saba".
        assert look_at(t.page, 'saba') is None
        t.sign_in(t.pin)  # the PIN moved too
        assert '25.00' in t.tile('4').inner_text()
        wait_for(lambda: late.page.get_by_role('button', name='Sign in').or_(
            late.page.locator('.tables')).count() > 0, what='the old tab reloading')
        assert look_at(t.page, 'saba') is None, 'the old tab must not bring the old database back'
        pickup(t, 'Rasmalai')
        numbers = [o['bill']['no'] for o in records(t.page, 'orders') if o.get('bill')]
        assert sorted(numbers) == [1, 2], numbers


def records_are_rescued_from_a_database_another_app_has_changed():
    with till(install=False, service_workers='block') as t:
        use_old_version(t.page)
        t.install()
        send_kot(t, '4', 'Rasmalai')
        t.page.goto(t.url + 'manifest.webmanifest')
        other_app(t.page, 2)
        mixed = look_at(t.page, 'saba')
        forget_sign_in(t.page)
        t.page.unroute('**/src/db/idb.js')
        t.page.goto(t.url)
        t.sign_in(t.pin)
        assert '25.00' in t.tile('4').inner_text()
        assert look_at(t.page, 'saba') == mixed, 'a database another app uses must not be changed'


def if_moving_records_fails_setup_is_never_offered():
    with till(install=False, service_workers='block') as t:
        use_old_version(t.page)
        t.install()
        send_kot(t, '4', 'Rasmalai')
        old = look_at(t.page, 'saba')
        forget_sign_in(t.page)
        broken = t.page.context.new_page()
        broken.add_init_script("""const put = IDBObjectStore.prototype.put; let n = 0;
          IDBObjectStore.prototype.put = function (...args) {
            n += 1;
            if (n === 50) throw new DOMException('full', 'QuotaExceededError');
            return put.apply(this, args);
          };""")
        t.page.close()
        broken.goto(t.url)
        broken.get_by_text('Saba could not start').wait_for()
        assert broken.get_by_text('Set up this till').count() == 0
        assert look_at(broken, 'saba') == old, 'the old records must be untouched'
        assert not (look_at(broken, STORE) or {'stores': {}})['stores'].get('records'), 'half a move was kept'
        t.page = broken.context.new_page()
        t.page.goto(t.url)
        t.sign_in(t.pin)
        assert '25.00' in t.tile('4').inner_text()


# ------------------------------------------------------------------- sharing


def two_devices_share_a_menu_and_bills():
    port = free_port()
    with site() as url, Process('tests/mock-postgrest.mjs', str(port), ready='Mock database'):
        def connect(t, code=None):
            t.page.locator('.sharing').click()
            t.click('Connect')
            if code:
                t.dialog().get_by_label('Pairing code from another till').fill(code)
            else:
                t.dialog().get_by_label('Project URL').fill(f'http://127.0.0.1:{port}')
                t.dialog().get_by_label('Anon public key').fill('anon-test-key')
            t.click('Connect', within=t.dialog())

        with till(url) as a, till(url) as b:
            connect(a)
            wait_for(lambda: a.page.locator('.sharing').inner_text() == 'Shared', what='sharing')
            a.page.locator('.sharing').click()
            a.click('Pair a device')
            code = a.dialog().get_by_label('Pairing code').input_value()
            a.click('Close', within=a.dialog().locator('footer'))

            connect(b, code)
            b.page.get_by_text('Join this restaurant?').wait_for()
            with b.page.expect_download():
                b.click('Back up and join')
            b.click('Yes, join now')
            wait_for(lambda: b.page.locator('.sharing').inner_text() == 'Shared', what='joining')

            a.go('/module/menu')
            a.page.get_by_label('Search dishes').fill('rasmalai')
            a.click('Edit')
            a.dialog().get_by_label('Price', exact=True).fill('30')
            a.click('Save')
            wait_for(lambda: [i for i in records(b.page, 'items') if i['id'] == 'rasmalai'][0]['pricePaise'] == 3000,
                     20, 'the new price arriving')

            a.page.context.set_offline(True)
            pickup(a, 'Rasmalai')
            number = records(a.page, 'orders')[0]['bill']['text']
            a.page.context.set_offline(False)
            b.go('/orders')
            wait_for(lambda: number in b.page.locator('body').inner_text(), 60, 'the offline bill arriving')
            row = b.page.locator('tbody tr').first
            assert 'Another till' in row.inner_text()
            assert row.get_by_role('button', name='Cancel').count() == 0


# ------------------------------------------------------------ the server till


def screens_on_one_server_stay_together_and_survive_a_wifi_fault():
    data = tempfile.mkdtemp(prefix='saba-e2e-')
    port = free_port()
    try:
        with Process('server/main.js', ready='listening on port', env={'PORT': str(port), 'SABA_DATA': data, 'SABA_MENU': 'practice'}) as server:
            pin = server.read_until(r'Admin PIN is (\d+)').group(1)
            url = f'http://localhost:{port}/'
            with till(url, install=False) as a, till(url, install=False) as b:
                for t in (a, b):
                    t.pin = pin
                    t.page.goto(url)
                    t.sign_in(pin)
                assert a.page.locator('.sharing').inner_text() == 'This till only'
                send_kot(a, '4', 'Rasmalai')
                wait_for(lambda: '25.00' in b.tile('4').inner_text(), what='the other screen updating')

                a.page.context.set_offline(True)
                send_kot(a, '6', 'Veg Burger')
                a.page.get_by_text('will be sent when it is back').wait_for()
                a.go('/order?type=PICKUP')
                a.dish('Rasmalai')
                a.click('Save & Print')
                a.page.get_by_text('Nothing was saved').wait_for()
                a.click('OK')
                assert a.total() == '25', 'what was typed must still be there'
                a.page.context.set_offline(False)
                wait_for(lambda: '80.00' in b.tile('6').inner_text(), 20, 'the waiting KOT arriving')
                wait_for(lambda: a.page.locator('.notice').inner_text() == '', 25, 'the warning clearing')
                assert b.page.evaluate('indexedDB.databases().then((all) => all.length)') == 0
    finally:
        shutil.rmtree(data, ignore_errors=True)


# -------------------------------------------------------------------- layout


SIZES = [(360, 740, True), (390, 844, True), (820, 1180, True), (1440, 900, False)]
PATHS = ['/tables', '/order', '/order?table=t4', '/order?type=PICKUP', '/live', '/live?tab=kot', '/orders', '/config',
         '/report/sales', '/dashboard', '/module/menu', '/module/users', '/module/cash', '/module/dayend',
         '/module/customers', '/module/backup', '/module/taxes', '/module/reservations']


def layout_holds_at_every_size_and_sign_out_is_always_reachable():
    for width, height, touch in SIZES:
        with till(viewport={'width': width, 'height': height}, has_touch=touch, is_mobile=touch) as t:
            phone = width <= 700
            t.table('4')
            for dish in ('Rasmalai', 'Special Shahi Paneer'):
                t.dish(dish)
            t.click('Save', within=t.dialog())
            if phone:
                assert not t.page.locator('.cart').is_visible()
                t.page.get_by_role('tab', name='Bill').click()
                assert not t.page.locator('.carte').is_visible()
            t.page.get_by_label('Bill summary').click()
            t.page.get_by_role('button', name='Customer', exact=True).click()
            assert not fits(t.page), f'{width} bill: {fits(t.page)}'
            t.page.get_by_role('button', name='Customer', exact=True).click()
            for name in ('Save', 'Save & Print', 'KOT', 'KOT & Print', 'Hold'):
                button = t.page.locator('.cart-actions').get_by_role('button', name=name, exact=True)
                button.scroll_into_view_if_needed()
                button.click(trial=True)  # fails if anything is covering it
            t.page.locator('.cart-actions').get_by_role('button', name='KOT', exact=True).click()
            t.page.locator('.tables').wait_for()
            for path in PATHS:
                t.go(path)
                t.page.wait_for_timeout(150)
                assert not fits(t.page), f'{width} {path}: {fits(t.page)}'
            t.go('/tables')
            covered = t.page.evaluate('''() => {
              const tile = document.querySelector('.running-kot');
              return tile.querySelector('b').getBoundingClientRect().bottom
                > tile.querySelector('.corner').getBoundingClientRect().top + 1;
            }''')
            assert not covered, f'the button hides the amount at {width}'
            t.tile('4').locator('.corner').click()
            t.page.locator('.kot-title').first.wait_for(state='attached')
            if phone:
                t.page.get_by_role('tab', name='Bill').click()
            t.click('Split')
            for tab in ('Percentage Wise', 'Item wise'):
                t.page.get_by_role('tab', name=tab).click()
                assert not fits(t.page), f'{width} split {tab}: {fits(t.page)}'
            t.page.keyboard.press('Escape')
            if touch:
                t.go('/tables')
                small = t.page.evaluate('''() => [...document.querySelectorAll('.btn, .corner, .bottom-nav button')]
                  .filter((n) => n.offsetParent && n.getBoundingClientRect().height < 40).map((n) => n.className)''')
                assert not small, f'too small to tap at {width}: {small}'
            t.page.get_by_role('button', name='Menu', exact=True).first.click()
            t.page.locator('.drawer').get_by_role('button', name='Logout').click()
            t.page.get_by_role('button', name='Sign in').wait_for()


def a_missing_file_is_named_instead_of_loading_for_ever():
    with till(install=False) as t:
        t.page.route('**/src/views/order.js', lambda route: route.fulfill(status=404, body=''))
        t.page.goto(t.url)
        t.page.get_by_text('src/views/order.js (404)').wait_for(timeout=12000)
        t.errors.clear()


if __name__ == '__main__':
    with sync_playwright() as play:
        chrome = play.chromium.launch()
        run([
            a_table_goes_from_blank_to_settled, removing_a_sent_dish_asks_why_then_for_a_manager,
            a_biller_must_get_a_manager_pin, pizza_limits_and_prices_match_the_video,
            short_codes_notes_and_open_items, splitting_ten_ways_frees_the_table_only_at_the_end,
            a_due_needs_a_phone_and_part_payment_leaves_cash, discounts_are_shown_exactly_as_they_are_saved,
            cancelling_needs_a_password_and_keeps_the_bill, held_orders_come_back_as_they_were,
            every_screen_opens_without_errors, the_day_can_be_closed,
            everything_survives_closing_the_tab, two_tabs_share_one_till_and_two_browsers_do_not,
            five_edits_wait_as_one_entry, a_half_cleared_till_is_never_set_up_again,
            it_opens_and_takes_orders_with_no_internet, a_backup_file_restores_the_till,
            it_starts_beside_other_apps_and_leaves_their_data_alone,
            another_app_still_works_when_it_is_opened_after_saba,
            records_from_version_3_0_0_are_moved_not_lost,
            records_are_rescued_from_a_database_another_app_has_changed,
            if_moving_records_fails_setup_is_never_offered,
            two_devices_share_a_menu_and_bills, screens_on_one_server_stay_together_and_survive_a_wifi_fault,
            layout_holds_at_every_size_and_sign_out_is_always_reachable,
            a_missing_file_is_named_instead_of_loading_for_ever,
        ])
