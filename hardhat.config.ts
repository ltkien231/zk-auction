import type { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox-viem";

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.28",
    // Optimizer keeps Auction under the 24 KB contract size limit (EIP-170) once NIZK verification is included.
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  networks: {
    hardhat: {
      hardfork: "prague",
      accounts: { count: 101 }, // 1 seller + up to 100 bidders (large-auction test)
    },
  },
  gasReporter: {
    enabled: true,
    currency: "USD",
    outputFile: "gas-report.txt",
    noColors: true,
    // coinmarketcap: process.env.COINMARKETCAP_API_KEY, // Optional: for USD pricing
  },
};

export default config;
