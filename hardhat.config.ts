import type { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox-viem";
import { existsSync } from "fs";

// Secrets come from .env (git-ignored): MNEMONIC (preferred) or PRIVATE_KEY, optional BASE_SEPOLIA_RPC.
// With MNEMONIC, account 0 is the purchaser and accounts 1..n are bidders (path m/44'/60'/0'/0/i).
if (existsSync(".env")) process.loadEnvFile(".env");
const mnemonic = process.env.MNEMONIC?.trim();
const key = process.env.PRIVATE_KEY?.trim();
const accounts = mnemonic
  ? { mnemonic, count: 101 } // purchaser + up to 100 bidders
  : key
    ? [key.startsWith("0x") ? key : `0x${key}`]
    : [];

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
    baseSepolia: {
      url: process.env.BASE_SEPOLIA_RPC ?? "https://sepolia.base.org",
      chainId: 84532,
      accounts,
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
