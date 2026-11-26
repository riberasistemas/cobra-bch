// Repayment signature page for CobraSettle: the freelancer signs, once per invoice, that this invoice's MUSD may pay
// down their own MUSD loan on Mezo (BorrowerOperationsSignatures.repayMUSDWithSignature, EIP-712 «RepayMUSD»).
// Nothing moves here: the signature only becomes useful when the client pays the exact invoice amount.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function mezoSignPage({ token, invoice, net, lang = 'en' }) {
  const es = lang === 'es';
  const T = es ? {
    title: 'Amortiza tu préstamo con esta factura', lead: 'Cuando tu cliente pague esta factura, el MUSD reducirá la deuda de tu préstamo en Mezo. Firmas una sola vez, sin mover nada: la firma solo vale para esta cantidad.',
    btn: 'Conectar cartera y firmar', wrong: 'Esa cartera no es la de cobro de esta factura. Usa', done: '✅ Firmado. Cuando el cliente pague, el MUSD amortizará tu préstamo. Ya puedes cerrar esta página.', noWallet: 'Abre esta página en un navegador con una cartera EVM (MetaMask, Rabby…) conectada a Mezo.', closed: 'Esta factura ya no está pendiente.',
  } : {
    title: 'Pay down your loan with this invoice', lead: 'When your client pays this invoice, the MUSD will lower the debt of your loan on Mezo. You sign once and nothing moves: the signature is only valid for this exact amount.',
    btn: 'Connect wallet and sign', wrong: 'That wallet is not this invoice payout address. Use', done: '✅ Signed. When the client pays, the MUSD will pay down your loan. You can close this page.', noWallet: 'Open this page in a browser with an EVM wallet (MetaMask, Rabby…) connected to Mezo.', closed: 'This invoice is no longer pending.',
  };
  return `<!doctype html><html lang="${es ? 'es' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Cobra · ${esc(T.title)}</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#0b0b12;color:#f2f2f7;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
.c{max-width:460px;width:100%;background:#151520;border:1px solid #2a2a3a;border-radius:18px;padding:22px}h1{font-size:1.25rem;margin:0 0 8px}p{color:#b8b8c8}
.inv{background:#0e0e18;border-radius:12px;padding:12px;margin:14px 0;font-size:.92rem}.inv b{color:#fff}button{width:100%;padding:14px;border:0;border-radius:12px;background:#ff6b2c;color:#fff;font-weight:800;font-size:1rem;cursor:pointer}
button:disabled{opacity:.5}.err{color:#ff7a8a;margin-top:10px;min-height:1.2em}.ok{color:#5dffa8}code{font-size:.8rem;word-break:break-all}</style></head>
<body><div class="c"><h1>🟠 ${esc(T.title)}</h1><p>${esc(T.lead)}</p>
<div class="inv">${esc(invoice.number)} · <b>${esc(invoice.amount)}</b> · ${esc(invoice.client)}<br><code>${esc(invoice.payout)}</code><br>${esc(net.name)}</div>
${invoice.open ? `<button id="b">${esc(T.btn)}</button>` : `<p>${esc(T.closed)}</p>`}<p class="err" id="e"></p></div>
<script>
const TOKEN=${JSON.stringify(token)}, PAYEE=${JSON.stringify(invoice.payout.toLowerCase())}, NET=${JSON.stringify({ chainId: `0x${net.chainId.toString(16)}`, chainName: net.name, rpc: net.rpc, explorer: net.explorer, bos: net.borrowerSignatures, id: net.chainId })}, T=${JSON.stringify(T)};
const $=(i)=>document.getElementById(i);
$('b')&&($('b').onclick=async()=>{
  $('e').textContent=''; const eth=window.ethereum; if(!eth) return ($('e').textContent=T.noWallet);
  $('b').disabled=true;
  try{
    const [from]=await eth.request({method:'eth_requestAccounts'});
    if(from.toLowerCase()!==PAYEE) throw new Error(T.wrong+' '+PAYEE);
    try{await eth.request({method:'wallet_switchEthereumChain',params:[{chainId:NET.chainId}]});}catch(e){ if(e.code!==4902) throw e; await eth.request({method:'wallet_addEthereumChain',params:[{chainId:NET.chainId,chainName:NET.chainName,rpcUrls:[NET.rpc],blockExplorerUrls:[NET.explorer],nativeCurrency:{name:'Bitcoin',symbol:'BTC',decimals:18}}]}); }
    // the exact MUSD amount of this invoice (the same watch the client will pay) and the loan nonce
    const q=await (await fetch('/pay/'+TOKEN+'/quote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({assetId:'mezo:musd',refundTo:'-'})})).json();
    if(!q.direct||!q.direct.wei) throw new Error(q.error||'quote');
    const info=await (await fetch('/mezo/sign/'+TOKEN+'/nonce?a='+from)).json();
    const deadline=Math.floor(Date.now()/1000)+45*86400;
    const typed={types:{EIP712Domain:[{name:'name',type:'string'},{name:'version',type:'string'},{name:'chainId',type:'uint256'},{name:'verifyingContract',type:'address'}],RepayMUSD:[{name:'amount',type:'uint256'},{name:'borrower',type:'address'},{name:'nonce',type:'uint256'},{name:'deadline',type:'uint256'}]},
      primaryType:'RepayMUSD',domain:{name:'BorrowerOperationsSignatures',version:'1',chainId:NET.id,verifyingContract:NET.bos},message:{amount:q.direct.wei,borrower:from,nonce:info.nonce,deadline:String(deadline)}};
    const signature=await eth.request({method:'eth_signTypedData_v4',params:[from,JSON.stringify(typed)]});
    const r=await fetch('/mezo/sign/'+TOKEN,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deposit:q.key,signature,deadline,signer:from})});
    if(!r.ok) throw new Error((await r.json().catch(()=>({}))).error||'save');
    $('b').remove(); $('e').className='ok'; $('e').textContent=T.done;
  }catch(e){ $('e').textContent=e?.message||String(e); $('b')&&($('b').disabled=false); }
});
</script></body></html>`;
}
