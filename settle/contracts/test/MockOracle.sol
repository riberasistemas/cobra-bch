// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Test only: a Chainlink-style BTC/USD feed with a fixed price, because Mezo's real oracle runs on a
/// chain precompile that a local fork cannot execute.
contract MockOracle {
    int256 public price;
    constructor(int256 price_) { price = price_; }
    function decimals() external pure returns (uint8) { return 8; }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, price, block.timestamp, block.timestamp, 1);
    }
}
