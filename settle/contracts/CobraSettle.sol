// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title CobraSettle
/// @notice Settles a Cobra invoice in MUSD on Mezo and lets the freelancer choose where the money lands:
///         their wallet, the MUSD Savings Rate (sMUSD, earning yield), or their own Mezo BTC loan (debt repaid).
///         Non-custodial: every payment is forwarded in the same transaction, the contract never keeps funds.
///         If the chosen destination is not possible (for example the repayment would take the loan below
///         Mezo's minimum debt), the MUSD goes to the freelancer's wallet instead, so a payment never fails
///         because of the destination.
/// @dev    Cobra watches the Settled event to mark the invoice as paid. Duplicate payments simply reach the payee.
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface IERC20Permit {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

/// MUSD Savings Rate on Mezo: deposit(uint256) takes MUSD from msg.sender and mints sMUSD (a transferable token) to it.
interface ISavingsRate {
    function deposit(uint256 assets) external;
}

/// Mezo's BorrowerOperationsSignatures: anyone can repay MUSD debt on a trove the borrower signed for (EIP-712).
interface IBorrowerOperationsSignatures {
    function repayMUSDWithSignature(
        uint256 amount,
        address upperHint,
        address lowerHint,
        address borrower,
        bytes memory signature,
        uint256 deadline
    ) external;
}

contract CobraSettle {
    enum Destination { Wallet, Savings, Repay }

    IERC20 public immutable musd;
    address public immutable savings; // sMUSD vault, or address(0) where there is none (then Savings falls back to Wallet)
    IBorrowerOperationsSignatures public immutable borrowerSignatures;

    event Settled(
        bytes32 indexed invoice,
        address indexed payee,
        address indexed payer,
        uint256 amount,
        Destination requested,
        Destination delivered,
        uint256 shares
    );

    error ZeroAmount();
    error ZeroPayee();
    error TransferFailed();

    constructor(address musd_, address savings_, address borrowerSignatures_) {
        musd = IERC20(musd_);
        savings = savings_;
        borrowerSignatures = IBorrowerOperationsSignatures(borrowerSignatures_);
    }

    /// @notice Pay an invoice. The payer approved `amount` MUSD to this contract beforehand.
    /// @param repaySignature   only for Destination.Repay: the payee's EIP-712 RepayMUSD signature for exactly `amount`
    /// @param repayDeadline    only for Destination.Repay: the deadline the payee signed
    function pay(
        bytes32 invoice,
        address payee,
        uint256 amount,
        Destination destination,
        bytes calldata repaySignature,
        uint256 repayDeadline
    ) external {
        _settle(invoice, payee, amount, destination, repaySignature, repayDeadline);
    }

    /// @notice Same as pay(), with an EIP-2612 permit so the payer needs a single transaction.
    ///         If the permit was already used (or front-run), the existing allowance is used instead.
    function payWithPermit(
        bytes32 invoice,
        address payee,
        uint256 amount,
        Destination destination,
        bytes calldata repaySignature,
        uint256 repayDeadline,
        uint256 permitDeadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        try IERC20Permit(address(musd)).permit(msg.sender, address(this), amount, permitDeadline, v, r, s) {} catch {}
        _settle(invoice, payee, amount, destination, repaySignature, repayDeadline);
    }

    function _settle(
        bytes32 invoice,
        address payee,
        uint256 amount,
        Destination destination,
        bytes calldata repaySignature,
        uint256 repayDeadline
    ) internal {
        if (amount == 0) revert ZeroAmount();
        if (payee == address(0)) revert ZeroPayee();
        if (!musd.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();

        Destination delivered = Destination.Wallet;
        uint256 shares;

        if (destination == Destination.Savings && savings != address(0)) {
            uint256 before = IERC20(savings).balanceOf(address(this));
            musd.approve(savings, amount);
            try ISavingsRate(savings).deposit(amount) {
                shares = IERC20(savings).balanceOf(address(this)) - before;
                if (!IERC20(savings).transfer(payee, shares)) revert TransferFailed();
                delivered = Destination.Savings;
            } catch {
                musd.approve(savings, 0);
            }
        } else if (destination == Destination.Repay) {
            // BorrowerOperations burns the MUSD from this contract (the caller) and lowers the payee's debt.
            try borrowerSignatures.repayMUSDWithSignature(amount, address(0), address(0), payee, repaySignature, repayDeadline) {
                delivered = Destination.Repay;
            } catch {}
        }

        if (delivered == Destination.Wallet) {
            if (!musd.transfer(payee, amount)) revert TransferFailed();
        }
        emit Settled(invoice, payee, msg.sender, amount, destination, delivered, shares);
    }
}
