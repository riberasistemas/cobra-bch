// Cloudflare Worker: Telegram calls /webhook, clients open /pay/<token>, a clock calls /tick every minute.

import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { createApi } from './telegram.js';
import { createIntents, IntentsError } from './intents.js';
import { createPayments, PayError, LN_ASSET } from './payments.js';
import { createMezo, MUSD_ASSET, DESTINATIONS, invoiceKey } from './mezo.js';
import { mezoSignPage } from './mezosign.js';
import { createConcordium, CCD_ASSET, parsePaymentHeader } from './concordium.js';
import { createLightning } from './lightning.js';
import { createBch, BCH_ASSET, PUSD_ASSET } from './bch.js';
import { createBot } from './bot.js';
import { budgetedAi } from './ai.js';
import { MINI_APP } from './miniapp.js';
import { payPage, publicInvoice } from './paypage.js';
import { BCH_WALLET_JS } from './bchwallet.gen.js';
import { landingPage, blazeBanner } from './landing.js';
import { createBridge, BridgeError } from './bridge.js';
import { bridgePage } from './bridgepage.js';
import { presentationPage } from './presentation.js';
import { LOGO_PNG_B64 } from './logo.gen.js';
import { BRIDGE_JS } from './bridge.gen.js';
import { newPayToken } from './payments.js';
import { isCashAddr } from './bch.js';

const DEMO_USER = 1; // a made-up Telegram id (real ids are larger) that owns the public demo invoices

/** /bridge (page), /bridge.js (browser code), /bridge/quote (POST), /bridge/status?d=<deposit address> */
async function handleBridge(req, env, url, deps) {
  const { intents } = build(env, deps);
  const bridge = createBridge(intents);
  if (url.pathname === '/bridge.js') return new Response(BRIDGE_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  if (url.pathname === '/bridge' && req.method === 'GET') {
    const stables = await bridge.stables().catch(() => []);
    return html(bridgePage({ stables, banner: blazeBanner({ presentation: env.PRESENTATION_URL, donate: env.DEMO_BCH_ADDRESS }) }));
  }
  if (url.pathname === '/bridge/quote' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    try {
      return Response.json(await bridge.quote({ direction: body.direction === 'in' ? 'in' : 'out', stable: String(body.stable || ''), amount: String(body.amount || ''), to: String(body.to || ''), refund: String(body.refund || '') }));
    } catch (e) {
      if (e instanceof BridgeError) return Response.json({ error: e.message, detail: { to: 'Check the destination address for that chain.', refund: 'Check your address on that chain.', amount: 'Check the amount.' }[e.message] || e.message }, { status: 400 });
      if (e instanceof IntentsError && e.status < 500) return Response.json({ error: 'intents', detail: e.detail }, { status: 400 });
      console.error('[bridge]', e.message);
      return Response.json({ error: 'unavailable', detail: 'NEAR Intents is not answering right now. Try again in a minute.' }, { status: 503 });
    }
  }
  if (url.pathname === '/bridge/status' && req.method === 'GET') {
    const d = url.searchParams.get('d') || '';
    if (!d || d.length > 120) return Response.json({ error: 'deposit' }, { status: 400 });
    try { return Response.json(await bridge.status(d)); } catch (e) { return Response.json({ status: 'UNKNOWN', error: e.message }, { status: 200 }); }
  }
  return html('Not found', 404);
}

/**
 * /demo: a fresh $0.10 invoice anyone can pay in BCH or PUSD on mainnet, to DEMO_BCH_ADDRESS. A visitor gets the same
 * open invoice for 20 minutes, so reloading does not pile them up.
 */
async function handleDemo(env, url, deps) {
  const { cfg, db } = build(env, deps);
  const address = env.DEMO_BCH_ADDRESS;
  if (!isCashAddr(address)) return new Response('Demo not configured', { status: 503 });
  const now = Date.now();
  await db.upsertUser({ id: DEMO_USER, first_name: 'Cobra demo', language_code: 'en' }, now);
  await db.setBusiness(DEMO_USER, 'Lucía Studio (Cobra demo)');
  await db.setPayout(DEMO_USER, 'bch', address);
  const ip = (url.searchParams.get('new') ? `${now}` : '') + (deps.ip || '');
  const key = `demo:${ip}`;
  const open = Number(await db.kvGet(key)) || 0;
  let inv = open ? await db.invoiceById(open) : null;
  if (!inv || inv.status !== 'SENT' || now - inv.created_at > 20 * 60_000) {
    const token = newPayToken();
    const id = await db.addInvoice({
      user_id: DEMO_USER, pay_token: token, number: `D${String((await db.countInvoices(DEMO_USER)) + 1).padStart(4, '0')}`,
      client_name: 'BCH BLAZE judge', description: 'Logo sketch (demo invoice)', amount_cents: 10, currency: 'USD',
      payout_chain: 'bch', payout_address: address, due_date: null, pay_url: `${cfg.publicUrl}/pay/${token}?lang=en`, created_at: now,
    });
    await db.kvSet(key, id);
    inv = await db.invoiceById(id);
  }
  return Response.redirect(`${url.origin}/pay/${inv.pay_token}?lang=en`, 302);
}
import { verifyInitData, toRow, toCsv } from './webapp.js';

export function build(env, deps = {}) {
  const cfg = loadConfig(env);
  const db = createDb(env.DB);
  const api = deps.api || createApi(cfg.token);
  const intents = deps.intents || createIntents(cfg.intents);
  const mezo = deps.mezo || createMezo(cfg.mezoNetwork, undefined, cfg.mezoSettle || null);
  const concordium = deps.concordium || createConcordium(cfg.concordiumNetwork);
  const lightning = deps.lightning || createLightning();
  const bch = deps.bch || createBch();
  const payments = createPayments({ db, intents, mezo, concordium, lightning, bch, api, cfg, clock: deps.clock, cashuPay: deps.cashuPay });
  const bot = createBot({ api, db, cfg, payments, intents, concordium, lightning, ai: budgetedAi(env.AI, db, cfg.aiCallsPerDay), clock: deps.clock });
  return { cfg, db, api, intents, mezo, concordium, payments, bot };
}

const secretOk = (env, url) => env.WEBHOOK_SECRET && url.searchParams.get('secret') === env.WEBHOOK_SECRET;
const html = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });

/** The agent's Verified by Concordium badge, checked live against the Agent Registry and cached ten minutes. */
async function badgeOf(cfg, db, concordium) {
  if (!cfg.concordiumBadge) return null;
  const cached = JSON.parse((await db.kvGet('badge')) || 'null');
  if (cached?.token === cfg.concordiumBadge && Date.now() - cached.at < 600_000) return cached;
  const r = await concordium.checkBadge(cfg.concordiumBadge);
  const badge = { at: Date.now(), token: cfg.concordiumBadge, valid: r.valid, url: r.url };
  await db.kvSet('badge', JSON.stringify(badge));
  return badge;
}

const b64json = (x) => btoa(unescape(encodeURIComponent(JSON.stringify(x))));

/**
 * x402 for Concordium invoices: GET /x402/<token> answers 402 with the payment requirements; the agent sends the CCD
 * transfer and repeats the request with X-PAYMENT (base64 JSON carrying the transaction hash). Cobra verifies it on chain,
 * settles the invoice, alerts the freelancer and answers 200 with X-PAYMENT-RESPONSE.
 */
async function handleX402(req, env, url, deps) {
  const token = url.pathname.split('/')[2] || '';
  const { db, concordium, payments } = build(env, deps);
  const inv = /^[A-Za-z0-9_-]{16,40}$/.test(token) ? await db.invoiceByToken(token) : null;
  if (!inv || inv.payout_chain !== 'ccd') return Response.json({ error: 'not found' }, { status: 404 });
  const invoice = { number: inv.number, description: inv.description, amount: inv.amount_cents / 100, currency: inv.currency };
  if (inv.status === 'PAID') return Response.json({ paid: true, invoice, tx: inv.paid_tx });
  if (inv.status !== 'SENT') return Response.json({ error: 'invoice closed' }, { status: 410 });

  const d = await payments.startPayment(inv, { assetId: CCD_ASSET });
  const requirements = {
    scheme: 'exact', network: concordium.net.x402, maxAmountRequired: d.direct.micro, asset: 'CCD', payTo: d.address,
    resource: url.origin + url.pathname, description: `Invoice ${inv.number}: ${inv.description}`, mimeType: 'application/json', maxTimeoutSeconds: 600,
    extra: { decimals: 6, invoice, proof: 'X-PAYMENT = base64 JSON {"x402Version":1,"scheme":"exact","network":"' + concordium.net.x402 + '","payload":{"txHash":"<hash of a CCD transfer of exactly maxAmountRequired microCCD to payTo>"}}' },
  };
  const required = (error, status = 402) => new Response(JSON.stringify({ x402Version: 1, error, accepts: [requirements] }), {
    status, headers: { 'content-type': 'application/json', 'payment-required': b64json({ x402Version: 1, accepts: [requirements] }) },
  });

  const header = req.headers.get('x-payment');
  if (!header) return required('X-PAYMENT header is required');
  const hash = parsePaymentHeader(header);
  if (!hash) return required('X-PAYMENT must be base64 JSON with payload.txHash');
  const r = await payments.settleX402(inv, hash);
  if (!r.ok) return required(r.why);
  const receipt = { success: true, transaction: hash, network: concordium.net.x402, payer: r.payer || null };
  return new Response(JSON.stringify({ paid: true, invoice, tx: r.tx }), { headers: { 'content-type': 'application/json', 'x-payment-response': b64json(receipt) } });
}

/** /mezo/sign/<token>: the freelancer signs that this invoice's MUSD may pay down their Mezo loan (CobraSettle). */
async function handleMezoSign(req, env, url, deps) {
  const [, , , token, action] = url.pathname.split('/');
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token || '')) return html('Not found', 404);
  const { db, mezo } = build(env, deps);
  const inv = await db.invoiceByToken(token);
  if (!inv || inv.payout_chain !== 'mezo' || !mezo.net.settle) return html('Not found', 404);
  if (!action && req.method === 'GET') {
    const lang = url.searchParams.get('lang') === 'es' ? 'es' : 'en';
    return html(mezoSignPage({ token, net: mezo.net, lang, invoice: { number: inv.number, client: inv.client_name, amount: `${(inv.amount_cents / 100).toFixed(2)} ${inv.currency}`, payout: inv.payout_address, open: inv.status === 'SENT' } }));
  }
  if (action === 'nonce' && req.method === 'GET') {
    const a = url.searchParams.get('a') || '';
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return Response.json({ error: 'address' }, { status: 400 });
    return Response.json({ nonce: await mezo.repayNonce(a) });
  }
  if (!action && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const dep = await db.getDeposit(String(b.deposit || ''));
    if (inv.status !== 'SENT' || !dep || dep.invoice_id !== inv.id || dep.origin_asset !== MUSD_ASSET) return Response.json({ error: 'invoice' }, { status: 400 });
    if (String(b.signer || '').toLowerCase() !== String(inv.payout_address).toLowerCase()) return Response.json({ error: 'signer' }, { status: 400 });
    if (!/^0x[0-9a-fA-F]{130}$/.test(String(b.signature || '')) || !(Number(b.deadline) * 1000 > Date.now())) return Response.json({ error: 'signature' }, { status: 400 });
    await db.kvSet(`repaysig:${dep.address}`, JSON.stringify({ signature: b.signature, deadline: Number(b.deadline) }));
    return Response.json({ ok: true });
  }
  return html('Not found', 404);
}

/** /pay/<token>, /pay/<token>/quote, /pay/<token>/status */
async function handlePay(req, env, url, deps) {
  const [, , token, action] = url.pathname.split('/');
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token || '')) return html('Not found', 404);
  const { cfg, db, intents, mezo, concordium, payments } = build(env, deps);
  const inv = await db.invoiceByToken(token);
  if (!inv) return html('Not found', 404);

  if (!action && req.method === 'GET') {
    const owner = await db.getUser(inv.user_id);
    const direct = {
      mezo: [{ assetId: MUSD_ASSET, symbol: 'MUSD', chain: 'mezo', chainName: mezo.net.name, direct: true }],
      ccd: [{ assetId: CCD_ASSET, symbol: 'CCD', chain: 'ccd', chainName: concordium.net.name, direct: true }],
      ln: [{ assetId: LN_ASSET, symbol: 'Lightning', chain: 'ln', chainName: 'Cashu ecash', direct: true }],
    }[inv.payout_chain];
    // BCH payouts: BCH and PUSD straight to the freelancer first, then anything else through 1Click
    const bchDirect = [
      { assetId: BCH_ASSET, symbol: 'BCH', chain: 'bch', chainName: 'Bitcoin Cash · WizardConnect', direct: true },
      { assetId: PUSD_ASSET, symbol: 'PUSD', chain: 'bch', chainName: 'ParyonUSD · Bitcoin Cash', direct: true },
    ];
    const viaIntents = async () => (await intents.payOptions().catch(() => [])).filter((o) => !(inv.payout_chain === 'bch' && o.chain === 'bch'));
    const options = inv.status !== 'SENT' ? [] : direct || [...(inv.payout_chain === 'bch' ? bchDirect : []), ...await viaIntents()];
    const badge = await badgeOf(cfg, db, concordium);
    return html(payPage({ token, invoice: publicInvoice(inv, owner), options, lang: owner?.lang, badge }));
  }

  if (action === 'quote' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    try {
      return Response.json(await payments.startPayment(inv, { assetId: body.assetId, refundTo: body.refundTo }));
    } catch (e) {
      if (e instanceof PayError) return Response.json({ error: e.code }, { status: 400 });
      if (e instanceof IntentsError && e.status < 500) return Response.json({ error: 'intents', detail: e.detail }, { status: 400 });
      console.error('[quote]', e.message);
      return Response.json({ error: 'unavailable' }, { status: 503 });
    }
  }

  // MUSD through CobraSettle: where this invoice's money lands and, for loan repayment, the freelancer's signature
  if (action === 'settle' && req.method === 'GET') {
    const dep = await db.getDeposit(url.searchParams.get('d') || '');
    if (!mezo.net.settle || !dep || dep.invoice_id !== inv.id || dep.origin_asset !== MUSD_ASSET) return Response.json({ settle: null });
    const q = JSON.parse(dep.quote);
    let dest = (await db.kvGet(`mezodest:${inv.user_id}`)) || 'wallet';
    const sig = JSON.parse((await db.kvGet(`repaysig:${dep.address}`)) || 'null');
    if (dest === 'repay' && (!sig || sig.deadline * 1000 < Date.now())) dest = 'wallet'; // not signed: the contract would fall back anyway
    return Response.json({
      settle: mezo.net.settle, musd: mezo.net.musd, chainId: mezo.net.chainId, key: q.key || invoiceKey(inv.id), payee: q.to, wei: q.wei,
      destination: DESTINATIONS.indexOf(dest), destinationName: dest, repay: dest === 'repay' ? sig : null,
    });
  }

  if (action === 'cashu' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    return Response.json(await payments.payCashu(inv, String(body.key || ''), String(body.token || '').slice(0, 20_000)));
  }

  if (action === 'status' && req.method === 'GET') {
    const address = url.searchParams.get('d');
    const dep = address ? await db.getDeposit(address) : null;
    if (dep && dep.invoice_id === inv.id && Date.now() - dep.checked_at > 4000) await payments.refresh(dep);
    const fresh = await db.invoiceByToken(token);
    const latest = dep && dep.invoice_id === inv.id ? await db.getDeposit(address) : null;
    return Response.json({ invoice: publicInvoice(fresh), deposit: latest ? payments.view(latest, fresh) : null });
  }

  return html('Not found', 404);
}

export default {
  async fetch(req, env, ctx, deps = {}) {
    const url = new URL(req.url);

    if (url.pathname === '/webhook' && req.method === 'POST') {
      if (req.headers.get('x-telegram-bot-api-secret-token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      const update = await req.json();
      // Answer Telegram at once; the AI and 1Click can take a few seconds.
      ctx.waitUntil(build(env, deps).bot.handleUpdate(update).catch((e) => console.error('[update]', e)));
      return new Response('ok');
    }

    if (url.pathname.startsWith('/pay/')) return handlePay(req, env, url, deps);
    if (url.pathname.startsWith('/mezo/sign/')) return handleMezoSign(req, env, url, deps);
    if (url.pathname === '/demo') return handleDemo(env, url, { ...deps, ip: req.headers.get('cf-connecting-ip') || '' });
    if (url.pathname.startsWith('/bridge')) return handleBridge(req, env, url, deps);
    if (url.pathname === '/presentation') return html(presentationPage());
    if (url.pathname === '/logo.png' || url.pathname === '/favicon.ico') return new Response(Uint8Array.from(atob(LOGO_PNG_B64), (c) => c.charCodeAt(0)), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
    if (url.pathname === '/' || url.pathname === '') return html(landingPage({ presentation: env.PRESENTATION_URL, donate: env.DEMO_BCH_ADDRESS }));
    // WizardConnect + transaction builder for "Pay with my wallet" on Bitcoin Cash invoices (client/bch-wallet.js)
    if (url.pathname === '/bch-wallet.js') return new Response(BCH_WALLET_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    if (url.pathname.startsWith('/x402/')) return handleX402(req, env, url, deps);

    // The Agent Card registered in the Concordium Agent Registry: served byte for byte, so its SHA-256 matches on chain.
    if (url.pathname === '/.well-known/agent-card.json') {
      const card = await createDb(env.DB).kvGet('agentcard');
      return card ? new Response(card, { headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } }) : Response.json({ error: 'not registered yet' }, { status: 404 });
    }
    if (url.pathname === '/setup/agent-card' && req.method === 'POST') {
      if (!secretOk(env, url)) return new Response('forbidden', { status: 403 });
      const text = await req.text();
      JSON.parse(text); // must be valid JSON
      await createDb(env.DB).kvSet('agentcard', text);
      const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
      return Response.json({ ok: true, sha256: sha });
    }

    if (url.pathname === '/app') return new Response(MINI_APP, { headers: { 'content-type': 'text/html; charset=utf-8' } });

    if ((url.pathname === '/app/data' || url.pathname === '/app/export') && req.method === 'POST') {
      const body = await req.json().catch(() => null);
      const who = await verifyInitData(body?.initData, env.BOT_TOKEN);
      if (!who) return new Response('forbidden', { status: 403 });
      const { db, api } = build(env, deps);
      const rows = (await db.invoices(who.id)).map(toRow);
      if (url.pathname === '/app/data') return Response.json({ rows, lang: (await db.getUser(who.id))?.lang });
      await api.sendTextFile(who.id, toCsv(rows), `cobra-invoices-${new Date().toISOString().slice(0, 10)}.csv`, '📊 Cobra');
      return new Response('ok');
    }

    // A shared clock Worker calls this every minute through a service binding. Its requests use the
    // made-up host "reloj", which no request from the internet can carry (Cloudflare routes by host).
    if (url.pathname === '/tick' && req.method === 'POST') {
      const viaBinding = url.hostname === 'reloj';
      if (!viaBinding && (!env.RELOJ_SECRET || req.headers.get('x-reloj-secret') !== env.RELOJ_SECRET)) return new Response('forbidden', { status: 403 });
      return new Response(await build(env, deps).bot.tick(Date.now()));
    }

    // The bot's picture: POST a JPG to /setup/photo?secret=WEBHOOK_SECRET
    if (url.pathname === '/setup/photo' && req.method === 'POST') {
      if (!secretOk(env, url)) return new Response('forbidden', { status: 403 });
      try {
        return Response.json({ ok: await build(env, deps).api.setProfilePhoto(await req.arrayBuffer()) });
      } catch (e) {
        return Response.json({ error: e.message }, { status: 502 });
      }
    }

    // Once after each deploy: Telegram webhook, command menu and Mini App button. /setup?secret=WEBHOOK_SECRET
    if (url.pathname === '/setup') {
      if (!secretOk(env, url)) return new Response('forbidden', { status: 403 });
      const { api, bot } = build(env, deps);
      try {
        await api.call('setWebhook', { url: `${url.origin}/webhook`, secret_token: env.WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'] });
        await api.call('setMyCommands', { commands: bot.commands });
        await api.call('setChatMenuButton', { menu_button: { type: 'web_app', text: '📊 Invoices', web_app: { url: `${url.origin}/app` } } });
      } catch (e) {
        return Response.json({ error: e.message }, { status: 502 });
      }
      return Response.json({ bot: (await api.call('getMe')).username, telegram: await api.call('getWebhookInfo') });
    }

    return new Response('Cobra · talk to Telegram, get paid in any crypto, receive USDC on NEAR', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },

  // Fallback clock if no shared clock Worker is bound: wrangler.toml [triggers] crons = ["* * * * *"]
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(build(env).bot.tick(Date.now()));
  },
};
