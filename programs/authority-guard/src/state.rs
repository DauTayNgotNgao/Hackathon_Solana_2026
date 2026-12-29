use anchor_lang::prelude::*;

use crate::actions::Action;
use crate::errors::GuardError;

pub const MAX_GUARDIANS: usize = 5;
pub const HOUR: i64 = 3_600;
pub const DAY: i64 = 24 * HOUR;

#[cfg(feature = "devnet")]
pub const MIN_OPERATOR_DELAY: i64 = 60;
#[cfg(not(feature = "devnet"))]
pub const MIN_OPERATOR_DELAY: i64 = DAY;
pub const MAX_OPERATOR_DELAY: i64 = 30 * DAY;
pub const MAX_GUARDIAN_DELAY: i64 = 7 * DAY;
/// Giá trị mặc định cho client (Console). Program không tự điền.
pub const DEFAULT_OPERATOR_DELAY: i64 = 48 * HOUR;
pub const DEFAULT_GUARDIAN_DELAY: i64 = DAY;

pub const MODE_NORMAL: u8 = 0;
pub const MODE_LOCKDOWN: u8 = 1;

pub const STATUS_PENDING: u8 = 0;
pub const STATUS_EXECUTED: u8 = 1;
pub const STATUS_CANCELLED: u8 = 2;

pub const GUARD_SEED: &[u8] = b"guard";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const PROPOSAL_SEED: &[u8] = b"proposal";

/// Thứ tự trường là hợp đồng byte với Watcher (docs/data-contract.md mục 3). Không đổi chỗ, chỉ thêm vào cuối.
#[account]
#[derive(InitSpace)]
pub struct Guard {
    pub creator: Pubkey,
    pub guard_id: u64,
    pub operator: Pubkey,
    /// Ô trống là Pubkey::default(). Chỉ `guardian_count` ô đầu có nghĩa.
    pub guardians: [Pubkey; MAX_GUARDIANS],
    pub guardian_count: u8,
    pub guardian_threshold: u8,
    pub operator_delay: i64,
    pub guardian_delay: i64,
    pub mode: u8,
    /// Tăng khi đổi chế độ, đổi operator, guardian, threshold hoặc ngưỡng đường nhanh. Đề xuất ở epoch cũ không thực thi được.
    pub mode_epoch: u32,
    pub proposal_count: u64,
    pub authority_bump: u8,
    pub bump: u8,
    /// Số phiếu guardian đủ để UpgradeProgram đi đường nhanh. 0 = mọi guardian.
    pub fast_track_threshold: u8,
}

impl Guard {
    pub fn active_guardians(&self) -> &[Pubkey] {
        &self.guardians[..self.guardian_count as usize]
    }

    pub fn guardian_index(&self, key: &Pubkey) -> Option<usize> {
        self.active_guardians().iter().position(|g| g == key)
    }

    /// Số phiếu để đề xuất của operator chạy ngay, không chờ eta. None nếu Guard không có đường nhanh.
    /// Chỉ nâng cấp program được dùng ngưỡng thấp hơn: sau đó upgrade authority vẫn nằm trong Guard nên còn sửa
    /// lại được. Hành động khác luôn cần mọi guardian (spec 5.5).
    pub fn fast_track_votes(&self, action: &Action) -> Option<u8> {
        if self.guardian_count < 2 {
            return None;
        }
        match action {
            Action::UpgradeProgram { .. } if self.fast_track_threshold != 0 => Some(self.fast_track_threshold),
            _ => Some(self.guardian_count),
        }
    }

    pub fn bump_epoch(&mut self) -> Result<()> {
        self.mode_epoch = self.mode_epoch.checked_add(1).ok_or(GuardError::Overflow)?;
        Ok(())
    }

    pub fn set_guardians(&mut self, guardians: &[Pubkey]) {
        self.guardians = [Pubkey::default(); MAX_GUARDIANS];
        self.guardians[..guardians.len()].copy_from_slice(guardians);
        self.guardian_count = guardians.len() as u8;
    }
}

/// Kiểm tra một cấu hình Guard đầy đủ. Dùng chung cho init_guard, propose và execute UpdateConfig.
pub fn validate_config(
    operator: &Pubkey,
    guardians: &[Pubkey],
    threshold: u8,
    operator_delay: i64,
    guardian_delay: i64,
    fast_track_threshold: u8,
) -> Result<()> {
    require!(*operator != Pubkey::default(), GuardError::InvalidOperator);
    require!(
        !guardians.is_empty() && guardians.len() <= MAX_GUARDIANS,
        GuardError::InvalidGuardians
    );
    for (i, g) in guardians.iter().enumerate() {
        require!(
            *g != Pubkey::default() && g != operator && !guardians[..i].contains(g),
            GuardError::InvalidGuardians
        );
    }
    require!(
        threshold >= 1 && threshold as usize <= guardians.len(),
        GuardError::InvalidThreshold
    );
    require!(
        (MIN_OPERATOR_DELAY..=MAX_OPERATOR_DELAY).contains(&operator_delay),
        GuardError::InvalidOperatorDelay
    );
    require!(
        (0..=MAX_GUARDIAN_DELAY).contains(&guardian_delay),
        GuardError::InvalidGuardianDelay
    );
    // Không thấp hơn guardian_threshold: đường nhanh không được cần ít khoá guardian hơn lối lockdown.
    require!(
        fast_track_threshold == 0
            || (fast_track_threshold >= threshold.max(2) && fast_track_threshold as usize <= guardians.len()),
        GuardError::InvalidFastTrackThreshold
    );
    Ok(())
}

/// Các trường cố định đứng trước, `action` (độ dài thay đổi) đứng cuối. Xem docs/data-contract.md mục 3.
#[account]
pub struct Proposal {
    pub guard: Pubkey,
    pub index: u64,
    pub proposer: Pubkey,
    pub by_guardian: bool,
    pub mode_epoch: u32,
    pub created_at: i64,
    pub eta: i64,
    /// Bitmap theo vị trí guardian trong `Guard.guardians`.
    pub approvals: u8,
    pub status: u8,
    pub fast_track: bool,
    pub executed_at: i64,
    pub bump: u8,
    pub action: Action,
}

impl Proposal {
    const FIXED: usize = 32 + 8 + 32 + 1 + 4 + 8 + 8 + 1 + 1 + 1 + 8 + 1;
    /// Kể cả 8 byte discriminator. Luôn cấp đủ cho Action dài nhất.
    pub const SPACE: usize = 8 + Self::FIXED + Action::MAX_SPACE;

    pub fn approval_count(&self) -> u8 {
        self.approvals.count_ones() as u8
    }
}
