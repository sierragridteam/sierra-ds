import test from "node:test";
import assert from "node:assert/strict";
import { SECRET_PARAMS, analyticsEnabled, prepareEvent, scrubChain, scrubText } from "../packages/design-system/src/lib/analytics.ts";

test("analytics runs only with a key and on a listed host", () => {
  const hosts = ["grid.sierragridteam.org"];
  assert.equal(analyticsEnabled("phc_x", "grid.sierragridteam.org", hosts), true);
  assert.equal(analyticsEnabled("phc_x", "GRID.sierragridteam.org", hosts), true);
  assert.equal(analyticsEnabled("phc_x", "localhost", hosts), false);
  assert.equal(analyticsEnabled("phc_x", "evil-grid.sierragridteam.org.example", hosts), false);
  assert.equal(analyticsEnabled("", "grid.sierragridteam.org", hosts), false);
  assert.equal(analyticsEnabled("  ", "grid.sierragridteam.org", hosts), false);
  assert.equal(analyticsEnabled(undefined, "grid.sierragridteam.org", hosts), false);
});

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

test("a secret parameter loses its value and keeps its name; nothing else is rewritten", () => {
  assert.equal(
    scrubText("https://members.sierragridteam.org/auth/callback?token_hash=abc&type=email&next=%2Fdocs"),
    "https://members.sierragridteam.org/auth/callback?token_hash=&type=email&next=%2Fdocs",
  );
  assert.equal(scrubText("https://m.example/cb?Code=abc&EMAIL=a%40b.c"), "https://m.example/cb?Code=&EMAIL=");
  assert.equal(
    scrubText("https://m.example/cb#access_token=a.b-c_d&refresh_token=r&type=recovery"),
    "https://m.example/cb#access_token=&refresh_token=&type=recovery",
  );
  assert.equal(scrubText("https://m.example/cb?code=1&q=a%20b+c&flag"), "https://m.example/cb?code=&q=a%20b+c&flag");
  assert.equal(scrubText("https://m.example/cb?code=1&code=2&v=3"), "https://m.example/cb?code=&code=&v=3");
  assert.equal(scrubText("token_hash=S&type=email"), "token_hash=&type=email");
});

test("a parameter is secret by what its name contains, in any case, with brackets", () => {
  assert.equal(
    scrubText(
      "/x?confirmation_token=S&Token_Hash=S&my.secret-thing=S&reset_password=S&X-Amz-Signature=S&api-key=S&auth_code=S&jwt=S&pwd=S&pass=S&sid=S&sig=S&session_id=S&hash=S&ticket=S&code[]=S&user[email]=S&user%5Bemail%5D=S&ok=1",
    ),
    "/x?confirmation_token=&Token_Hash=&my.secret-thing=&reset_password=&X-Amz-Signature=&api-key=&auth_code=&jwt=&pwd=&pass=&sid=&sig=&session_id=&hash=&ticket=&code[]=&user[email]=&user%5Bemail%5D=&ok=1",
  );
  for (const name of SECRET_PARAMS) assert.equal(scrubText(`/x?${name}=v&ok=1`), `/x?${name}=&ok=1`, name);
});

test("a secret value ends at its own separator, not at an encoded one inside it", () => {
  assert.equal(scrubText("/x?password=ab%26SECRET&ok=1"), "/x?password=&ok=1");
  assert.equal(scrubText("/x?password=ab%3BSECRET;x)]}'O"), "/x?password=");
  assert.equal(scrubText("/x?password=O'SEKRET&x=1"), "/x?password=&x=1");
  assert.equal(scrubText("/login?email=SECmail%2Bx%26y@x.org"), "/login?email=");
  assert.equal(scrubText("/x?token=abc)SECRET&z=1"), "/x?token=&z=1");
  assert.equal(scrubText("/x?password=ab#cd<e>f;g'h&ok=1"), "/x?password=&ok=1");
  assert.equal(scrubText("/x?token=abc#section"), "/x?token=");
  // An address inside an attribute: the value ends at the attribute's quote, and says so.
  // Outside an address nothing but "&" and white space ends it: too much goes, never too little.
  assert.equal(scrubText('<a href="/x?token=abc">here</a> and'), '<a href="/x?token= and');
  assert.equal(scrubText('Cookie: session={"id":"abc","u":7} sent'), "Cookie: session= sent");
  assert.equal(scrubText('password=p"ss w0rd'), "password= w0rd");
  // A quoted value, outside a query, goes with its quotes kept.
  assert.equal(scrubText('/cb?token="SEKRET"&v=1'), '/cb?token=""&v=1');
  assert.equal(scrubText('GET /x?a=1&code="1234" failed'), 'GET /x?a=1&code="" failed');
  assert.equal(scrubText('token="SEKRET"tail next'), 'token="" next');
  assert.equal(scrubText('token="SEKRET'), 'token=""');
  assert.equal(scrubText("token='my secret' x"), "token='' x");
  assert.equal(scrubText('password=\\"hunter2\\" x'), 'password=\\"\\" x');
  assert.equal(scrubText("failed for /x?token=abc (503)"), "failed for /x?token= (503)");
});

test("credentials are found in relative addresses, hash routes, nested addresses and other text", () => {
  assert.equal(scrubText("/auth/confirm?token_hash=secret&view=list"), "/auth/confirm?token_hash=&view=list");
  assert.equal(scrubText("//m.example/cb?code=secret"), "//m.example/cb?code=");
  assert.equal(scrubText("  https://m.example/cb?code=secret"), "  https://m.example/cb?code=");
  assert.equal(scrubText("https://m.example/#/cb?access_token=secret"), "https://m.example/#/cb?access_token=");
  assert.equal(
    scrubText("https://m.example/login?next=%2Fauth%2Fconfirm%3Ftoken_hash%3Dsecret%26type%3Demail&v=1"),
    "https://m.example/login?next=%2Fauth%2Fconfirm%3Ftoken_hash%3D%26type%3Demail&v=1",
  );
  assert.equal(
    scrubText("/x?redirect=%2Fx%3Ftoken%3Da%2526SECRET%26keep%3D1&z=1"),
    "/x?redirect=%2Fx%3Ftoken%3D%26keep%3D1&z=1",
  );
  assert.equal(
    scrubText("https://m.example/a?redirect_to=https%253A%252F%252Fx%252Fcb%253Fcode%253Dsecret%2526a%253D1&b=2"),
    "https://m.example/a?redirect_to=https%253A%252F%252Fx%252Fcb%253Fcode%253D%2526a%253D1&b=2",
  );
  assert.equal(
    scrubChain('a:attr__href="/auth/confirm?token_hash=secret&v=1"nth-child="1"'),
    'a:attr__href="/auth/confirm?token_hash=&v=1"nth-child="1"',
  );
});

test("a click's path keeps its attributes when a tag or class reads like a secret", () => {
  for (const chain of [
    'div.auth__card:attr__class="auth__card"nth-child="1"nth-of-type="1"',
    'ul.roads-key:attr__aria-label="Road legend"attr__class="roads-key"nth-child="2"',
    'code:nth-child="1"nth-of-type="1"',
    'input.input--code:attr__class="input input--code"attr__type="text"nth-child="1"',
    'button.btn.btn--ghost:attr__data-analytics-consent=""attr__type="button"text="Cookies"',
    'a:attr__title="Enter code="nth-child="1"nth-of-type="2"',
    'a:attr__href="/reset/token="text="/r/token="',
    `a:attr__title="it's"nth-child="1";div.x:attr__id="o'clock"nth-child="3"`,
    'div.@container.flex.gap-4:nth-child="1"nth-of-type="2"',
    'div.data-[code=open]:hidden.flex:attr__id="x"nth-child="1"',
    'a:text="say \\"hi\\" to them"nth-child="1"',
  ]) {
    assert.equal(scrubChain(chain), chain);
    assert.equal(prepareEvent({ properties: { $elements_chain: chain } }, "grid").properties.$elements_chain, chain);
  }
});

test("in a click's path each attribute is scrubbed on its own, and one named like a secret is emptied", () => {
  for (const [chain, expected] of [
    ['a:attr__href="/p?token=a\\"b&keep=1"nth-child="1"', 'a:attr__href="/p?token=&keep=1"nth-child="1"'],
    ['a:attr__href="/x?token=abc"nth-child="1";div:text="x"', 'a:attr__href="/x?token="nth-child="1";div:text="x"'],
    ['a:attr__data-token="ab\\"cd"nth-child="1"', 'a:attr__data-token=""nth-child="1"'],
    ['a:attr__data-key="SEKRET"nth-child="1"', 'a:attr__data-key=""nth-child="1"'],
    [`a:attr__title="code='tis"nth-child="1";div.x:attr__id="it's"`, `a:attr__title="code=''"nth-child="1";div.x:attr__id="it's"`],
    ['a:attr__data-json="{\\"token\\":\\"S\\",\\"n\\":1}"nth-child="1"', 'a:attr__data-json="{\\"token\\":\\"\\",\\"n\\":1}"nth-child="1"'],
    ['a:text="mail jane@x.org"href="https://u:p@h/x"', 'a:text="mail <removed>"href="https://h/x"'],
    ['a:attr__data-token.id="S"attr__data-auth:user="T"nth-child="1"', 'a:attr__data-token.id=""attr__data-auth:user=""nth-child="1"'],
    // A value that ended in a backslash: the quote closes it when a name follows.
    ['a:attr__data-path="C:\\"attr__data-token="S"nth-child="1"', 'a:attr__data-path="C:"attr__data-token=""nth-child="1"'],
    // A quote PostHog escaped twice over is still inside the value.
    ['a:text="jwt%3D\\\\"S\\\\" x"nth-child="1"', 'a:text="jwt%3D x"nth-child="1"'],
    ['a:text="\\"sid\\": \\"a\\"S\\""nth-child="1"', 'a:text="\\"sid\\": \\"\\""nth-child="1"'],
  ]) {
    assert.equal(scrubChain(chain), expected);
    assert.equal(scrubChain(expected), expected);
  }
  assert.equal(scrubChain('a:attr__href="/members?q=jane&code=2"nth-child="1"', true), 'a:attr__href="/members"nth-child="1"');
  assert.equal(scrubChain('a:href="/a\\?q=1"nth-child="1"', true), 'a:href="/a"nth-child="1"');
  // Not a path at all: read as text.
  assert.equal(scrubChain("see /x?token=abc"), "see /x?token=");
  const long = "a".repeat(1_000_000);
  const started = performance.now();
  scrubChain(long);
  scrubChain('a="' + long);
  scrubChain('a:x="\\\\'.repeat(200_000));
  assert.ok(performance.now() - started < 1000);
  const event = prepareEvent({ properties: { $elements: [{ tag_name: "input", "attr__data-token": "abc", attr__class: "input--code" }] } }, "grid");
  assert.deepEqual(event.properties.$elements, [{ tag_name: "input", "attr__data-token": "", attr__class: "input--code" }]);
});

test("a name is read through any encoding, and needs no separator before it", () => {
  for (const [given, expected] of [
    ["/x?my%2Dtoken=S&ok=1", "/x?my%2Dtoken=&ok=1"],
    ["/x?%74oken=S&ok=1", "/x?%74oken=&ok=1"],
    ["/x?sb:token=S&my~token=S&access+token=S&$token=S&ok=1", "/x?sb:token=&my~token=&access+token=&$token=&ok=1"],
    ["?next=%2Fcb%3Fuser%255Btoken%255D%3DSEKRET%26ok%3D1", "?next=%2Fcb%3Fuser%255Btoken%255D%3D%26ok%3D1"],
    [`/x?${"a".repeat(120)}_token=S&ok=1`, `/x?${"a".repeat(120)}_token=&ok=1`],
    [`/x?token_${"a".repeat(120)}=S&ok=1`, `/x?token_${"a".repeat(120)}=&ok=1`],
    ["/x?redirect=token=SEKRET&ok=1", "/x?redirect=token=&ok=1"],
    ["/x?x=1,token=SEKRET&ok=1", "/x?x=1,token=&ok=1"],
    ["/x?a=1%25252525253Ftoken%25252525253DSEKRET", "/x?a=1%25252525253Ftoken%25252525253D"],
    ["Request failed: token=SEKRET for user", "Request failed: token= for user"],
    ["Error:token=SEKRET", "Error:token="],
    ["failed (token=SEKRET) again", "failed (token= again"],
    ['said token=SEKRET" then', "said token= then"],
    ["user[sid]=S&x-sig=T&passage=ok", "user[sid]=&x-sig=&passage=ok"],
    ['{\\"token\\":\\"S\\",\\"ok\\":\\"1\\"}', '{\\"token\\":\\"\\",\\"ok\\":\\"1\\"}'],
    ['{"token"     :"S","ok":1}', '{"token"     :"","ok":1}'],
    ["params: a=1, password=SEKRET", "params: a=1, password="],
    ["Cookie: a=1; session=SEKRET; sb-access-token=SEKRET2", "Cookie: a=1; session= sb-access-token="],
    ['upstream said {"access_token":"SEKRET","expires_in":3600, "user" : {"password" : "a\\"b"}}', 'upstream said {"access_token":"","expires_in":3600, "user" : {"password" : ""}}'],
  ])
    assert.equal(scrubText(given), expected);
});

test("passwords in an address, signed tokens and email addresses are removed wherever they are", () => {
  assert.equal(scrubText("https://user:secret@m.example/x"), "https://m.example/x");
  assert.equal(scrubText(`/cb#${JWT}`), "/cb#<removed>");
  assert.equal(scrubText(`upstream said ${JWT}.`), "upstream said <removed>.");
  assert.equal(scrubText(`?next=%2Fcb%3Fdata%3D${JWT}%26ok%3D1`), "?next=%2Fcb%3Fdata%3D<removed>%26ok%3D1");
  assert.equal(scrubText(`Bearer%20sb_${JWT}`), "Bearer%20sb_<removed>");
  const long = `eyJ${"a".repeat(20_000)}.${"b".repeat(20_000)}.${"c".repeat(5_000)}`;
  assert.equal(scrubText(`x ${long} y`), "x <removed> y");
  assert.equal(scrubText("eyJhbGci.eyJ is not a token.eyJzdWIi"), "eyJhbGci.eyJ is not a token.eyJzdWIi");
  assert.equal(scrubText("postgres://jane:p!SEKRET@db.internal/app"), "postgres://db.internal/app");
  assert.equal(scrubText("https://jane:p@ss@db/app"), "https://db/app");
  assert.equal(scrubText("postgres://admin:it'sSEKRET@db:5432/x"), "postgres://db:5432/x");
  assert.equal(scrubText("bob@163.com, jane@3m.com"), "<removed>, <removed>");
  assert.equal(scrubText("/img/icon@x2.png logo@2x.png pkg@0.10.0"), "/img/icon@x2.png logo@2x.png pkg@0.10.0");
  assert.equal(scrubText("eyJhbGciOiJIUzI1NiJ9.e30.SEKRETsignature123"), "<removed>");
  assert.equal(scrubText("eyJhbGciOiJIUzI1NiJ9.abcdefghij.klmnopqrstu.SEKRETpart4.part5 x"), "<removed> x");
  assert.equal(scrubText("token='it\\'s SEKRET' x"), "token='' x");
  assert.equal(scrubText('{"sid": "a\\"b"c", "n": 1}'), '{"sid": "", "n": 1}');
  // JSON quoted inside JSON, its value holding a quote and a comma.
  assert.equal(scrubText(JSON.stringify({ msg: JSON.stringify({ token: 'aaa",SEKRET', n: 1 }) })), JSON.stringify({ msg: JSON.stringify({ token: "", n: 1 }) }));
  assert.equal(scrubText("eyJhbGciOiJub25lIn0.eyJzdWIiOiJib2IifQ. x"), "<removed> x");
  assert.equal(scrubText("eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..Zm9vYmFyYmF6cXV4.Y2lwaGVydGV4dGNpcGhlcnRleHQ.dGFnZ3RhZ2d0YWdn"), "<removed>");
  for (const chain of ['a:nth-child="1"text="a\\\\\\"b"', 'x="\\"sid\\":\\"sid'])
    assert.equal(scrubChain(scrubChain(chain)), scrubChain(chain));
  assert.equal(scrubText("to o'brien@x.org and jane%2Edoe%40x.org"), "to <removed> and <removed>");
  assert.equal(scrubText('{"jane@x.org":"Jane Doe"}'), '{"<removed>":"Jane Doe"}');
  assert.equal(scrubText('see "//jane:pw@host/x"'), 'see "//host/x"');
  assert.equal(scrubText("?next=%2Fcb%3Fwho%3Djane%2540example.org"), "?next=%2Fcb%3Fwho%3D<removed>");
  assert.equal(scrubText("to jane%2Bnews%40example.org now"), "to <removed> now");
  assert.equal(scrubText("to josé@exämple.org now"), "to <removed> now");
  assert.equal(scrubText("?login_hint=jane.doe+x@mail.example.org&ok=1"), "?login_hint=<removed>&ok=1");
  assert.equal(scrubText("?q=jane%40x.org&ok=1"), "?q=<removed>&ok=1");
  assert.equal(scrubText("/members/jane@x.org/edit"), "/members/<removed>/edit");
  assert.equal(scrubText("Write to info@sierragridteam.org today"), "Write to <removed> today");
});

test("text with nothing secret is returned exactly as given", () => {
  for (const value of [
    "https://grid.sierragridteam.org/roads/?road=hwy4&from=2026-11-01T10:00:00Z#closures",
    `https://grid.sierragridteam.org/mesh/packets/?packet=ab12cd34ab12cd34&at=2026-12-01T00:00:00.000Z&kind=ADVERT&gateway=${"a".repeat(64)}`,
    "https://grid.sierragridteam.org/search/?q=ebbetts+pass&status=all&severity=SEVERE&pages=3&selection=none",
    "https://sierragridteam.org",
    "https://members.sierragridteam.org/resources#some%20id",
    "https://x.example/#/route?a=1",
    "https://medium.com/@user/post",
    "",
    "$direct",
    "the code is abc",
    "a;b;c=1",
    "TypeError: Cannot read properties of undefined (reading 'token')",
    "/brand/logo@2x.png",
    "node_modules/@sierragridteam/design-system@0.10.0/src/lib/ui.ts",
    'a.btn:attr__class="btn"nth-child="1"nth-of-type="1"href="/roads/"',
    '{"status":"ok","count":3}',
  ])
    assert.equal(scrubText(value), value);
});

test("private addresses lose their whole query and fragment, absolute or relative", () => {
  assert.equal(
    scrubText("https://members.sierragridteam.org/members?q=jane+doe#row-7", true),
    "https://members.sierragridteam.org/members",
  );
  assert.equal(scrubText("/members?q=jane+doe#row-7", true), "/members");
  assert.equal(scrubText("https://members.sierragridteam.org/members#row-7", true), "https://members.sierragridteam.org/members");
  assert.equal(scrubText("https://members.sierragridteam.org/members", true), "https://members.sierragridteam.org/members");
  // An absolute address inside other text loses them too; a relative one there only its secrets.
  assert.equal(scrubText("failed for https://m.example/a?q=1&code=2 (503)", true), "failed for https://m.example/a (503)");
  assert.equal(scrubText('see wss://x.y/#my%2Dtoken="S" now', true), "see wss://x.y/ now");
  // What was removed may have been all that kept the text from being an address.
  assert.equal(scrubText("/x?token=a\u00a0b#f", true), "/x");
});

test("scrubbing what is already scrubbed changes nothing", () => {
  for (const value of [
    "https://m.example/cb?token_hash=abc&type=email#access_token=x",
    '<a href="/x?token=abc">',
    'said token=SEKRET" then',
    '/cb?token="S"x&y=1',
    '{\\"token\\":\\"S\\"}',
    '/x#{"token":"a b"}',
    "sid%253Da%2526x@h.co",
    "j@x.orgtoken%3DSEKRET",
    'Cookie: session={"id":"abc","u":7}',
    '{"jane@x.org":"Jane Doe","password":"x"}',
    "https://jane:p@ss@db/app?next=%2Fcb%3Fcode%3Dabc",
    `Bearer ${JWT} for jane@x.org`,
  ]) {
    const once = scrubText(value);
    assert.equal(scrubText(once), once, value);
    assert.equal(scrubText(scrubText(value, true), true), scrubText(value, true), value);
  }
});

test("long text is scrubbed in time proportional to its length", () => {
  for (const text of [
    "a.".repeat(250_000),
    "?" + "token".repeat(100_000),
    "?" + "token.".repeat(100_000),
    "v1.2-rc.".repeat(60_000),
    "eyJ" + "a".repeat(300_000),
    "&token=".repeat(70_000),
    "https://".repeat(60_000),
    ("a".repeat(64) + "@b.").repeat(7_000),
    "eyJ".repeat(300_000),
    "eyJaaaaaaaa.".repeat(80_000),
    "%3D".repeat(300_000),
    "token%253D%2526".repeat(60_000),
    '"a":"'.repeat(200_000),
    "//a".repeat(300_000),
    "x://".repeat(200_000),
  ]) {
    const started = performance.now();
    scrubText(text);
    scrubText(text, true);
    // About 0.3 s at worst on a laptop; the earlier patterns took 20 to 50 s on these.
    assert.ok(performance.now() - started < 5_000, `${text.slice(0, 12)}… took ${performance.now() - started} ms`);
  }
});

test("an event is named for its site and every text in it is scrubbed, however deep", () => {
  let deep = { value: "/x?token=abc" };
  for (let i = 0; i < 40; i++) deep = { inner: deep };
  const cyclic = { href: "/x?code=abc" };
  cyclic.self = cyclic;
  const event = prepareEvent(
    {
      properties: {
        $current_url: "https://m.example/cb?token_hash=abc",
        $referrer: "https://m.example/login?email=a%40b.c",
        $pathname: "/cb",
        count: 3,
        missing: null,
        $set: { $current_url: "https://m.example/cb?code=abc" },
        $elements: [{ tag_name: "a", attr__href: "/auth/confirm?token_hash=abc&v=1" }, { attr__action: "https://o.example/x?code=abc" }],
        $elements_chain: 'a:attr__href="/auth/confirm?token_hash=abc&v=1"',
        $exception_list: [{ value: "fetch failed for https://m.example/cb?token_hash=abc", stacktrace: { frames: [{ filename: "https://m.example/_astro/a.js?v=1" }] } }],
        deep,
        cyclic,
      },
      $set: { $current_url: "https://m.example/cb?code=abc" },
      $set_once: { $initial_referrer: "https://m.example/a?token=abc" },
    },
    "members",
  );
  assert.equal(event.properties.site, "members");
  // PostHog's own ids pass as they are, whatever they look like.
  const ids = { distinct_id: "auth0|key=abc123", $device_id: "jane@x.org", $session_id: "s", token: "phc_key=1" };
  assert.deepEqual(prepareEvent({ properties: { ...ids, other: "jane@x.org" } }, "grid").properties, { ...ids, other: "<removed>", site: "grid" });
  assert.equal(event.properties.$current_url, "https://m.example/cb?token_hash=");
  assert.equal(event.properties.$referrer, "https://m.example/login?email=");
  assert.equal(event.properties.count, 3);
  assert.equal(event.properties.missing, null);
  assert.deepEqual(event.properties.$elements, [{ tag_name: "a", attr__href: "/auth/confirm?token_hash=&v=1" }, { attr__action: "https://o.example/x?code=" }]);
  assert.equal(event.properties.$exception_list[0].stacktrace.frames[0].filename, "https://m.example/_astro/a.js?v=1");
  assert.equal(event.properties.cyclic.self, event.properties.cyclic);
  assert.equal(event.$set_once.$initial_referrer, "https://m.example/a?token=");
  event.properties.cyclic = undefined;
  assert.equal(JSON.stringify(event).includes("abc"), false);
  assert.deepEqual(prepareEvent({}, "grid"), { properties: { site: "grid" } });
});
