// CobraSettle on a fork of Mezo mainnet: real MUSD, MUSD Savings Rate and MUSD loan contracts.
require("@nomicfoundation/hardhat-chai-matchers");
const { expect } = require("chai");
const { ethers, network } = require("hardhat");

const DEP = "@mezo-org/musd-contracts/deployments/mainnet";
const dep = (n) => require(`${DEP}/${n}.json`);
const MUSD = dep("MUSD"), BO = dep("BorrowerOperations"), BOS = dep("BorrowerOperationsSignatures"), TM = dep("TroveManager"), PF = dep("PriceFeed");
const SAVINGS = "0xb4D498029af77680cD1eF828b967f010d06C51CC"; // MUSD Savings Rate (sMUSD)
const MUSD_HOLDER = "0x52e604c44417233b6CcEDDDc0d640A405Caacefb"; // MUSD/BTC pool, used only to fund the test payer
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)", "function nonces(address) view returns (uint256)", "function name() view returns (string)"];
const E = (n) => ethers.parseEther(String(n));
const INV = ethers.id("INV-0042");

describe("CobraSettle (fork of Mezo mainnet)", function () {
  let settle, musd, smusd, bo, bos, tm, payer, payee, borrower;

  before(async function () {
    [payer, payee, borrower] = await ethers.getSigners();
    musd = new ethers.Contract(MUSD.address, [...ERC20, ...MUSD.abi.filter((f) => f.name === "permit")], payer);
    smusd = new ethers.Contract(SAVINGS, ERC20, payer);
    bo = new ethers.Contract(BO.address, BO.abi, borrower);
    bos = new ethers.Contract(BOS.address, BOS.abi, borrower);
    tm = new ethers.Contract(TM.address, TM.abi, borrower);
    settle = await (await ethers.getContractFactory("CobraSettle")).deploy(MUSD.address, SAVINGS, BOS.address);
    // fund the payer with 5,000 MUSD from the pool
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [MUSD_HOLDER] });
    await network.provider.send("hardhat_setBalance", [MUSD_HOLDER, "0x56BC75E2D63100000"]);
    const holder = await ethers.getSigner(MUSD_HOLDER);
    await musd.connect(holder).transfer(payer.address, E(5000));
  });

  it("Wallet: the payee gets the MUSD and the invoice is announced", async function () {
    const before = await musd.balanceOf(payee.address);
    await musd.approve(await settle.getAddress(), E(100));
    await expect(settle.pay(INV, payee.address, E(100), 0, "0x", 0))
      .to.emit(settle, "Settled").withArgs(INV, payee.address, payer.address, E(100), 0, 0, 0);
    expect(await musd.balanceOf(payee.address) - before).to.equal(E(100));
    expect(await musd.balanceOf(await settle.getAddress())).to.equal(0n);
  });

  it("Savings: the MUSD goes into the MUSD Savings Rate and the payee receives sMUSD", async function () {
    const before = await smusd.balanceOf(payee.address);
    await musd.approve(await settle.getAddress(), E(250));
    const tx = await settle.pay(ethers.id("INV-0043"), payee.address, E(250), 1, "0x", 0);
    const ev = (await tx.wait()).logs.map((l) => { try { return settle.interface.parseLog(l); } catch { return null; } }).find((x) => x?.name === "Settled");
    expect(ev.args.delivered).to.equal(1n);
    expect(ev.args.shares).to.be.gt(0n);
    expect(await smusd.balanceOf(payee.address) - before).to.equal(ev.args.shares);
    expect(await musd.balanceOf(await settle.getAddress())).to.equal(0n);
    expect(await smusd.balanceOf(await settle.getAddress())).to.equal(0n);
  });

  it("Repay: the payment lowers the payee's own Mezo BTC loan, with the payee's signature", async function () {
    // Mezo's oracle runs on a chain precompile a fork cannot execute: the PriceFeed owner points it to a fixed 90,000 $ feed
    const pf = new ethers.Contract(PF.address, PF.abi, payer);
    const owner = await pf.owner();
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [owner] });
    await network.provider.send("hardhat_setBalance", [owner, "0x56BC75E2D63100000"]);
    const oracle = await (await ethers.getContractFactory("MockOracle")).deploy(90000n * 10n ** 8n);
    await pf.connect(await ethers.getSigner(owner)).setOracle(await oracle.getAddress());
    // the borrower opens a real trove: 5 BTC of collateral, 3,000 MUSD of debt
    await network.provider.send("hardhat_setBalance", [borrower.address, "0x" + E(10).toString(16)]);
    await bo.openTrove(E(3000), ethers.ZeroAddress, ethers.ZeroAddress, { value: E(5) });
    const debtBefore = await tm.getTroveDebt(borrower.address);

    const amount = E(400), deadline = BigInt(Math.floor(Date.now() / 1000)) + 86400n * 30n;
    const d = await bos.eip712Domain();
    const domain = { name: d.name, version: d.version, chainId: d.chainId, verifyingContract: d.verifyingContract };
    const types = { RepayMUSD: [{ name: "amount", type: "uint256" }, { name: "borrower", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] };
    const sig = await borrower.signTypedData(domain, types, { amount, borrower: borrower.address, nonce: await bos.getNonce(borrower.address), deadline });

    await musd.approve(await settle.getAddress(), amount);
    await expect(settle.pay(ethers.id("INV-0044"), borrower.address, amount, 2, sig, deadline))
      .to.emit(settle, "Settled").withArgs(ethers.id("INV-0044"), borrower.address, payer.address, amount, 2, 2, 0);
    const debtAfter = await tm.getTroveDebt(borrower.address);
    expect(debtBefore - debtAfter).to.be.gte(amount - E(1)); // interest accrued in between can round the figure
    expect(await musd.balanceOf(await settle.getAddress())).to.equal(0n);
  });

  it("Repay below Mezo's minimum debt is refused by Mezo, so the MUSD goes to the payee's wallet", async function () {
    const amount = E(900), deadline = BigInt(Math.floor(Date.now() / 1000)) + 86400n;
    const d = await bos.eip712Domain();
    const domain = { name: d.name, version: d.version, chainId: d.chainId, verifyingContract: d.verifyingContract };
    const types = { RepayMUSD: [{ name: "amount", type: "uint256" }, { name: "borrower", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] };
    const sig = await borrower.signTypedData(domain, types, { amount, borrower: borrower.address, nonce: await bos.getNonce(borrower.address), deadline });
    const debtBefore = await tm.getTroveDebt(borrower.address), walletBefore = await musd.balanceOf(borrower.address);
    await musd.approve(await settle.getAddress(), amount);
    await expect(settle.pay(ethers.id("INV-0047"), borrower.address, amount, 2, sig, deadline))
      .to.emit(settle, "Settled").withArgs(ethers.id("INV-0047"), borrower.address, payer.address, amount, 2, 0, 0);
    expect(await musd.balanceOf(borrower.address) - walletBefore).to.equal(amount);
    expect(await tm.getTroveDebt(borrower.address)).to.be.gte(debtBefore);
  });

  it("Repay that is not possible (bad signature) falls back to the payee's wallet, the payment never fails", async function () {
    const before = await musd.balanceOf(borrower.address);
    await musd.approve(await settle.getAddress(), E(50));
    await expect(settle.pay(ethers.id("INV-0045"), borrower.address, E(50), 2, "0x1234", 1))
      .to.emit(settle, "Settled").withArgs(ethers.id("INV-0045"), borrower.address, payer.address, E(50), 2, 0, 0);
    expect(await musd.balanceOf(borrower.address) - before).to.equal(E(50));
  });

  it("payWithPermit: one transaction for the payer, no separate approval", async function () {
    const amount = E(75), deadline = BigInt(Math.floor(Date.now() / 1000)) + 3600n;
    const net = await ethers.provider.getNetwork();
    const domain = { name: await musd.name(), version: "1", chainId: net.chainId, verifyingContract: MUSD.address };
    const types = { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] };
    const s = ethers.Signature.from(await payer.signTypedData(domain, types, { owner: payer.address, spender: await settle.getAddress(), value: amount, nonce: await musd.nonces(payer.address), deadline }));
    const before = await musd.balanceOf(payee.address);
    await settle.payWithPermit(ethers.id("INV-0046"), payee.address, amount, 0, "0x", 0, deadline, s.v, s.r, s.s);
    expect(await musd.balanceOf(payee.address) - before).to.equal(amount);
  });

  it("rejects zero amounts and an empty payee", async function () {
    await expect(settle.pay(INV, payee.address, 0, 0, "0x", 0)).to.be.revertedWithCustomError(settle, "ZeroAmount");
    await musd.approve(await settle.getAddress(), E(1));
    await expect(settle.pay(INV, ethers.ZeroAddress, E(1), 0, "0x", 0)).to.be.revertedWithCustomError(settle, "ZeroPayee");
  });
});
