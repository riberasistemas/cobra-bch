// Deploys CobraSettle on Mezo. Usage: npx hardhat run scripts/deploy.js --network mezoTestnet (or mezo)
// The deployer key is read from .env (DEPLOYER_KEY, never committed). Prints the address for MEZO_SETTLE.
require("fs").readFileSync(".env", "utf8").split("\n").forEach((l) => { const [k, v] = l.split("="); if (k && v) process.env[k] = v.trim(); });
const { ethers, network } = require("hardhat");
const ADDR = {
  mezoTestnet: { musd: "0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503", savings: ethers.ZeroAddress, bos: "0xD757e3646AF370b15f32EB557F0F8380Df7D639e" },
  mezo: { musd: "0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186", savings: "0xb4D498029af77680cD1eF828b967f010d06C51CC", bos: "0xB57ab578BF20b3e318f3EFAA587C51DBccE5df7a" },
}[network.name];
async function main() {
  if (!ADDR) throw new Error(`unknown network ${network.name}`);
  const [me] = await ethers.getSigners();
  console.log("deployer", me.address, "balance", ethers.formatEther(await ethers.provider.getBalance(me.address)), "BTC");
  const c = await (await ethers.getContractFactory("CobraSettle")).deploy(ADDR.musd, ADDR.savings, ADDR.bos);
  await c.waitForDeployment();
  console.log("CobraSettle", network.name, await c.getAddress(), "tx", c.deploymentTransaction().hash);
}
main().catch((e) => { console.error(e); process.exit(1); });
