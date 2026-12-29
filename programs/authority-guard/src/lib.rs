//! Authority Guard: giữ upgrade/mint authority thay dự án.
//!
//! Lệnh của operator (khoá Ed25519) phải chờ time lock. Guardian (tài khoản Vector, ví dụ Falcon-512)
//! có thể huỷ đề xuất hoặc bật lockdown. Đủ toàn bộ guardian (từ 2 trở lên) thì đi đường nhanh;
//! riêng nâng cấp program có thể đặt ngưỡng thấp hơn (`fast_track_threshold`).
//! Đặc tả: specs/authority-guard/. **Chưa audit. Không dùng trên mainnet.**

use anchor_lang::prelude::*;

pub mod actions;
pub mod cpi;
pub mod errors;
pub mod state;

use actions::{Action, TokenAuthority};
use cpi::{ExecAccounts, LOADER_V3};
use errors::GuardError;
use state::*;

declare_id!("AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf");

#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug)]
pub struct InitGuardParams {
    pub operator: Pubkey,
    pub guardians: Vec<Pubkey>,
    pub guardian_threshold: u8,
    pub operator_delay: i64,
    pub guardian_delay: i64,
    /// 0 = đường nhanh cần mọi guardian.
    pub fast_track_threshold: u8,
}

#[program]
pub mod authority_guard {
    use super::*;

    /// Tạo Guard. Authority PDA `["authority", guard]` không có account, chỉ là địa chỉ để nhận quyền.
    pub fn init_guard(ctx: Context<InitGuard>, guard_id: u64, params: InitGuardParams) -> Result<()> {
        validate_config(
            &params.operator,
            &params.guardians,
            params.guardian_threshold,
            params.operator_delay,
            params.guardian_delay,
            params.fast_track_threshold,
        )?;
        let guard_key = ctx.accounts.guard.key();
        let (_, authority_bump) =
            Pubkey::find_program_address(&[AUTHORITY_SEED, guard_key.as_ref()], ctx.program_id);

        let guard = &mut ctx.accounts.guard;
        guard.creator = ctx.accounts.creator.key();
        guard.guard_id = guard_id;
        guard.operator = params.operator;
        guard.set_guardians(&params.guardians);
        guard.guardian_threshold = params.guardian_threshold;
        guard.operator_delay = params.operator_delay;
        guard.guardian_delay = params.guardian_delay;
        guard.fast_track_threshold = params.fast_track_threshold;
        guard.mode = MODE_NORMAL;
        guard.mode_epoch = 0;
        guard.proposal_count = 0;
        guard.authority_bump = authority_bump;
        guard.bump = ctx.bumps.guard;
        Ok(())
    }

    /// Normal: chỉ operator đề xuất. Lockdown: chỉ guardian đề xuất, phiếu của người đề xuất được tính luôn.
    pub fn propose(ctx: Context<Propose>, action: Action) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let signer = ctx.accounts.proposer.key();
        let guard = &mut ctx.accounts.guard;

        let (by_guardian, approvals, delay) = if guard.mode == MODE_NORMAL {
            require_keys_eq!(signer, guard.operator, GuardError::NotOperator);
            (false, 0u8, guard.operator_delay)
        } else {
            let index = guard
                .guardian_index(&signer)
                .ok_or(GuardError::NotGuardian)?;
            (true, 1u8 << index, guard.guardian_delay)
        };
        action.check(guard, by_guardian)?;
        if let Action::UpgradeProgram { buffer, .. } = &action {
            // Buffer phải do Authority PDA giữ ngay từ lúc đề xuất: Guard không có lệnh ghi buffer,
            // nên code được duyệt chính là code sẽ được cài.
            let authority = cpi::authority_address(&guard.key(), guard.authority_bump, ctx.program_id)?;
            let info = ctx
                .remaining_accounts
                .iter()
                .find(|a| a.key == buffer)
                .ok_or(GuardError::MissingAccount)?;
            require!(
                cpi::read_buffer_authority(info)? == Some(authority),
                GuardError::BufferNotFrozen
            );
        }

        let index = guard.proposal_count;
        guard.proposal_count = index.checked_add(1).ok_or(GuardError::Overflow)?;

        let proposal = &mut ctx.accounts.proposal;
        proposal.guard = guard.key();
        proposal.index = index;
        proposal.proposer = signer;
        proposal.by_guardian = by_guardian;
        proposal.mode_epoch = guard.mode_epoch;
        proposal.created_at = now;
        proposal.eta = now.checked_add(delay).ok_or(GuardError::Overflow)?;
        proposal.approvals = approvals;
        proposal.status = STATUS_PENDING;
        proposal.fast_track = false;
        proposal.executed_at = 0;
        proposal.bump = ctx.bumps.proposal;
        proposal.action = action;
        Ok(())
    }

    /// Guardian thêm phiếu. Dùng cho threshold ở Lockdown và cho đường nhanh ở Normal.
    pub fn approve(ctx: Context<Approve>) -> Result<()> {
        let guard = &ctx.accounts.guard;
        let proposal = &mut ctx.accounts.proposal;
        let index = guard
            .guardian_index(&ctx.accounts.guardian.key())
            .ok_or(GuardError::NotGuardian)?;
        require!(proposal.status == STATUS_PENDING, GuardError::NotPending);
        require!(proposal.mode_epoch == guard.mode_epoch, GuardError::StaleProposal);
        let bit = 1u8 << index;
        require!(proposal.approvals & bit == 0, GuardError::AlreadyApproved);
        proposal.approvals |= bit;
        Ok(())
    }

    /// Guardian huỷ được mọi đề xuất của operator, nhưng với đề xuất của guardian thì chỉ huỷ được đề xuất của chính
    /// mình: nếu không, một khoá guardian bị lộ huỷ mãi được mọi đề xuất bỏ nó ra (security-review.md G1, AC14).
    /// Operator chỉ huỷ đề xuất của chính mình khi ở Normal.
    pub fn cancel(ctx: Context<Cancel>) -> Result<()> {
        let guard = &ctx.accounts.guard;
        let proposal = &mut ctx.accounts.proposal;
        let signer = ctx.accounts.signer.key();
        require!(proposal.status == STATUS_PENDING, GuardError::NotPending);
        let is_guardian = guard.guardian_index(&signer).is_some();
        let by_guardian_allowed = is_guardian && (!proposal.by_guardian || signer == proposal.proposer);
        let by_own_operator = guard.mode == MODE_NORMAL
            && !proposal.by_guardian
            && signer == guard.operator
            && signer == proposal.proposer;
        require!(by_guardian_allowed || by_own_operator, GuardError::NotAllowedToCancel);
        proposal.status = STATUS_CANCELLED;
        Ok(())
    }

    /// Một guardian là đủ. Tăng mode_epoch nên mọi đề xuất cũ mất hiệu lực.
    pub fn lockdown(ctx: Context<Lockdown>) -> Result<()> {
        let guard = &mut ctx.accounts.guard;
        require!(
            guard.guardian_index(&ctx.accounts.guardian.key()).is_some(),
            GuardError::NotGuardian
        );
        require!(guard.mode == MODE_NORMAL, GuardError::GuardLocked);
        guard.mode = MODE_LOCKDOWN;
        guard.bump_epoch()
    }

    /// Người giữ upgrade authority hiện tại chuyển quyền vào Authority PDA của Guard (SetAuthorityChecked).
    pub fn adopt_program(ctx: Context<AdoptProgram>) -> Result<()> {
        let a = &ctx.accounts;
        let exec = ExecAccounts {
            guard: a.guard.key(),
            authority: a.authority.to_account_info(),
            authority_bump: a.guard.authority_bump,
            remaining: &[],
        };
        cpi::adopt_program(
            &exec,
            &a.program.to_account_info(),
            &a.programdata.to_account_info(),
            &a.current_authority.to_account_info(),
            &a.loader.to_account_info(),
        )
    }

    /// Người giữ một quyền của mint (mint, freeze, permanent delegate) chuyển quyền đó vào Authority PDA.
    pub fn adopt_mint(ctx: Context<AdoptMint>, authority_type: TokenAuthority) -> Result<()> {
        let a = &ctx.accounts;
        let exec = ExecAccounts {
            guard: a.guard.key(),
            authority: a.authority.to_account_info(),
            authority_bump: a.guard.authority_bump,
            remaining: &[],
        };
        cpi::adopt_mint(
            &exec,
            &a.mint.to_account_info(),
            &a.current_authority.to_account_info(),
            &a.token_program.to_account_info(),
            authority_type,
        )
    }

    /// Ai cũng gọi được khi đủ điều kiện (người gọi chỉ trả phí).
    /// Account cho CPI (program, programdata, buffer, mint, token program, loader, sysvar...) đi qua remaining_accounts.
    pub fn execute<'info>(ctx: Context<'_, '_, 'info, 'info, Execute<'info>>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let exec = ExecAccounts {
            guard: ctx.accounts.guard.key(),
            authority: ctx.accounts.authority.to_account_info(),
            authority_bump: ctx.accounts.guard.authority_bump,
            remaining: ctx.remaining_accounts,
        };
        let guard = &mut ctx.accounts.guard;
        let proposal = &mut ctx.accounts.proposal;
        require!(proposal.status == STATUS_PENDING, GuardError::NotPending);
        require!(proposal.mode_epoch == guard.mode_epoch, GuardError::StaleProposal);

        let approvals = proposal.approval_count();
        let enough_votes = !proposal.by_guardian
            && guard.mode == MODE_NORMAL
            && guard.fast_track_votes(&proposal.action).is_some_and(|need| approvals >= need);
        let fast_track = enough_votes && now < proposal.eta;
        if !fast_track {
            require!(now >= proposal.eta, GuardError::TooEarly);
            if proposal.by_guardian {
                require!(guard.mode == MODE_LOCKDOWN, GuardError::GuardNotLocked);
                require!(
                    approvals >= guard.guardian_threshold,
                    GuardError::NotEnoughApprovals
                );
            } else {
                require!(guard.mode == MODE_NORMAL, GuardError::GuardLocked);
            }
        }

        // Đánh dấu trước khi làm hành động, để không thực thi lặp.
        proposal.status = STATUS_EXECUTED;
        proposal.executed_at = now;
        proposal.fast_track = fast_track;
        let action = proposal.action.clone();
        action.apply(guard, proposal.by_guardian, &exec)
    }
}

#[derive(Accounts)]
#[instruction(guard_id: u64)]
pub struct InitGuard<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        init,
        payer = creator,
        space = 8 + Guard::INIT_SPACE,
        seeds = [GUARD_SEED, creator.key().as_ref(), &guard_id.to_le_bytes()],
        bump
    )]
    pub guard: Account<'info, Guard>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Propose<'info> {
    #[account(mut)]
    pub guard: Account<'info, Guard>,
    #[account(
        init,
        payer = payer,
        space = Proposal::SPACE,
        seeds = [PROPOSAL_SEED, guard.key().as_ref(), &guard.proposal_count.to_le_bytes()],
        bump
    )]
    pub proposal: Account<'info, Proposal>,
    /// Operator (Normal) hoặc guardian (Lockdown). Có thể là PDA Vector ký qua Passthrough.
    pub proposer: Signer<'info>,
    /// Trả rent cho Proposal. Tách khỏi proposer vì tài khoản Vector không trả rent được.
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Approve<'info> {
    pub guard: Account<'info, Guard>,
    #[account(mut, has_one = guard)]
    pub proposal: Account<'info, Proposal>,
    pub guardian: Signer<'info>,
}

#[derive(Accounts)]
pub struct Cancel<'info> {
    pub guard: Account<'info, Guard>,
    #[account(mut, has_one = guard)]
    pub proposal: Account<'info, Proposal>,
    pub signer: Signer<'info>,
}

#[derive(Accounts)]
pub struct Lockdown<'info> {
    #[account(mut)]
    pub guard: Account<'info, Guard>,
    pub guardian: Signer<'info>,
}

#[derive(Accounts)]
pub struct AdoptProgram<'info> {
    pub guard: Account<'info, Guard>,
    /// CHECK: owner (loader v3), loại account và địa chỉ programdata được kiểm trong cpi::adopt_program.
    pub program: UncheckedAccount<'info>,
    /// CHECK: phải khớp programdata ghi trong account program; kiểm trong cpi::adopt_program.
    #[account(mut)]
    pub programdata: UncheckedAccount<'info>,
    pub current_authority: Signer<'info>,
    /// CHECK: Authority PDA, seeds và bump được kiểm ở đây.
    #[account(seeds = [AUTHORITY_SEED, guard.key().as_ref()], bump = guard.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: đúng địa chỉ BPF Upgradeable Loader.
    #[account(address = LOADER_V3)]
    pub loader: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct AdoptMint<'info> {
    pub guard: Account<'info, Guard>,
    /// CHECK: owner phải là token_program; layout kiểm trong cpi::adopt_mint.
    #[account(mut)]
    pub mint: UncheckedAccount<'info>,
    pub current_authority: Signer<'info>,
    /// CHECK: Authority PDA, seeds và bump được kiểm ở đây.
    #[account(seeds = [AUTHORITY_SEED, guard.key().as_ref()], bump = guard.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: chỉ nhận SPL Token hoặc Token-2022, kiểm trong cpi::adopt_mint.
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Execute<'info> {
    #[account(mut)]
    pub guard: Account<'info, Guard>,
    #[account(mut, has_one = guard)]
    pub proposal: Account<'info, Proposal>,
    /// CHECK: chỉ là địa chỉ PDA ký thay trong CPI. Seeds và bump được kiểm ở đây.
    #[account(seeds = [AUTHORITY_SEED, guard.key().as_ref()], bump = guard.authority_bump)]
    pub authority: UncheckedAccount<'info>,
}
