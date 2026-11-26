require("@nomicfoundation/hardhat-ethers");

// Tests run on a local copy (fork) of Mezo mainnet, so they use the real MUSD, Savings Rate and loan contracts.
module.exports = {
  solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris" } },
  networks: {
    hardhat: { chainId: 31612, forking: { url: process.env.MEZO_RPC || "https://mezo-mainnet.boar.network" } },
    mezoTestnet: { url: "https://rpc.test.mezo.org", chainId: 31611, accounts: require("fs").existsSync(".env") && /DEPLOYER_KEY=0x/.test(require("fs").readFileSync(".env","utf8")) ? [require("fs").readFileSync(".env","utf8").match(/DEPLOYER_KEY=(0x\w+)/)[1]] : [] },
    mezo: { url: "https://mezo-mainnet.boar.network", chainId: 31612, accounts: require("fs").existsSync(".env") && /DEPLOYER_KEY=0x/.test(require("fs").readFileSync(".env","utf8")) ? [require("fs").readFileSync(".env","utf8").match(/DEPLOYER_KEY=(0x\w+)/)[1]] : [] },
  },
  mocha: { timeout: 300000 },
};
