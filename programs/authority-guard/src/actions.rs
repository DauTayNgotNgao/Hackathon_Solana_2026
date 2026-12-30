use anchor_lang::prelude::*;

use crate::cpi::{self, ExecAccounts};
use crate::errors::GuardError;
use crate::state::{validate_config, Guard, MAX_GUARDIANS, MODE_LOCKDOWN, MODE_NORMAL};

/// Quyền của mint mà Guard giữ được. Thứ tự là một phần của định dạng Proposal: chỉ thêm vào cuối.
/// Từ `CloseMint` trở đi là quyền nằm trong extension của Token-2022 (security-review.md G7).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum TokenAuthority {
    MintTokens,
    FreezeAccount,
    PermanentDelegate,
    CloseMint,
    TransferFeeConfig,
    WithheldWithdraw,
    InterestRate,
    TransferHookProgramId,
    MetadataPointer,
    GroupPointer,
    GroupMemberPointer,
    ScaledUiAmount,
    Pause,
    ConfidentialTransferMint,
    ConfidentialTransferFeeConfig,
    PermissionedBurn,
    TokenMetadata,
    TokenGroup,
}

/// Trường nào là None thì giữ nguyên.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug, Default)]
pub struct ConfigChange {
    pub operator: Option<Pubkey>,
    pub guardians: Option<Vec<Pubkey>>,
    pub guardian_threshold: Option<u8>,
    pub operator_delay: Option<i64>,
    pub guardian_delay: Option<i64>,
    pub fast_track_threshold: Option<u8>,
}

/// Thứ tự biến thể là một phần của định dạng account Proposal. Chỉ thêm vào cuối.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub enum Action {
    Noop,
    UpgradeProgram {
        program: Pubkey,
        buffer: Pubkey,
        spill: Pubkey,
    },
    SetProgramAuthority {
        program: Pubkey,
        new_authority: Pubkey,
    },
    SetTokenAuthority {
        mint: Pubkey,
        authority_type: TokenAuthority,
        new_authority: Option<Pubkey>,
    },
    UpdateConfig {
        change: ConfigChange,
    },
    Unlock {
        new_operator: Option<Pubkey>,
    },
}

impl Action {
    /// UpdateConfig là biến thể dài nhất: tag + Option<Pubkey> + Option<Vec<Pubkey; 5>> + Option<u8> + 2 × Option<i64> + Option<u8>.
    pub const MAX_SPACE: usize = 1 + 33 + (1 + 4 + 32 * MAX_GUARDIANS) + 2 + 9 + 9 + 2;

    /// Kiểm tra lúc propose và lúc execute. `by_guardian` là đề xuất của guardian.
    pub fn check(&self, guard: &Guard, by_guardian: bool) -> Result<()> {
        match self {
            Action::Noop => Ok(()),
            Action::UpdateConfig { change } => {
                if let Some(list) = &change.guardians {
                    require!(list.len() <= MAX_GUARDIANS, GuardError::InvalidGuardians);
                }
                let next = resulting_config(guard, change);
                validate_config(
                    &next.operator,
                    &next.guardians,
                    next.threshold,
                    next.operator_delay,
                    next.guardian_delay,
                    next.fast_track_threshold,
                )
            }
            Action::Unlock { new_operator } => {
                require!(
                    by_guardian && guard.mode == MODE_LOCKDOWN,
                    GuardError::ActionNotAllowed
                );
                // Lockdown thường vì khoá operator bị lộ: thoát lockdown phải kèm operator mới (G2, AC15).
                // Kiểu vẫn là Option để giữ định dạng Proposal; None bị từ chối.
                let op = new_operator.as_ref().ok_or(GuardError::UnlockNeedsNewOperator)?;
                require!(*op != guard.operator, GuardError::UnlockNeedsNewOperator);
                validate_config(
                    op,
                    guard.active_guardians(),
                    guard.guardian_threshold,
                    guard.operator_delay,
                    guard.guardian_delay,
                    guard.fast_track_threshold,
                )
            }
            // Account của program/mint được kiểm lúc execute (buffer kiểm thêm lúc propose, xem lib.rs).
            Action::UpgradeProgram { .. }
            | Action::SetProgramAuthority { .. }
            | Action::SetTokenAuthority { .. } => Ok(()),
        }
    }

    /// Chỉ gọi sau khi execute đã kiểm tra đủ điều kiện và đã đánh dấu đề xuất là Executed.
    pub fn apply(&self, guard: &mut Guard, by_guardian: bool, exec: &ExecAccounts) -> Result<()> {
        self.check(guard, by_guardian)?;
        match self {
            Action::Noop => Ok(()),
            Action::UpdateConfig { change } => {
                let next = resulting_config(guard, change);
                let identity_changed = next.operator != guard.operator
                    || next.guardians.as_slice() != guard.active_guardians()
                    || next.threshold != guard.guardian_threshold
                    || next.fast_track_threshold != guard.fast_track_threshold;
                guard.operator = next.operator;
                guard.set_guardians(&next.guardians);
                guard.guardian_threshold = next.threshold;
                guard.operator_delay = next.operator_delay;
                guard.guardian_delay = next.guardian_delay;
                guard.fast_track_threshold = next.fast_track_threshold;
                if identity_changed {
                    guard.bump_epoch()?;
                }
                Ok(())
            }
            Action::Unlock { new_operator } => {
                if let Some(op) = new_operator {
                    guard.operator = *op;
                }
                guard.mode = MODE_NORMAL;
                guard.bump_epoch()
            }
            Action::UpgradeProgram { program, buffer, spill } => {
                cpi::upgrade_program(exec, program, buffer, spill)
            }
            Action::SetProgramAuthority { program, new_authority } => {
                cpi::set_program_authority(exec, program, new_authority)
            }
            Action::SetTokenAuthority { mint, authority_type, new_authority } => {
                cpi::set_token_authority(exec, mint, *authority_type, *new_authority)
            }
        }
    }
}

struct Config {
    operator: Pubkey,
    guardians: Vec<Pubkey>,
    threshold: u8,
    operator_delay: i64,
    guardian_delay: i64,
    fast_track_threshold: u8,
}

fn resulting_config(guard: &Guard, change: &ConfigChange) -> Config {
    Config {
        operator: change.operator.unwrap_or(guard.operator),
        guardians: change
            .guardians
            .clone()
            .unwrap_or_else(|| guard.active_guardians().to_vec()),
        threshold: change.guardian_threshold.unwrap_or(guard.guardian_threshold),
        operator_delay: change.operator_delay.unwrap_or(guard.operator_delay),
        guardian_delay: change.guardian_delay.unwrap_or(guard.guardian_delay),
        fast_track_threshold: change.fast_track_threshold.unwrap_or(guard.fast_track_threshold),
    }
}
