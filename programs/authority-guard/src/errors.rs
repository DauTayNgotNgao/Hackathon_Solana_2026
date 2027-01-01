use anchor_lang::prelude::*;

// Thứ tự quyết định mã lỗi (6000 + vị trí). Test và Console dựa vào thứ tự này: chỉ thêm vào cuối.
#[error_code]
pub enum GuardError {
    #[msg("Chỉ operator mới làm được việc này")]
    NotOperator,
    #[msg("Người ký không phải guardian của Guard")]
    NotGuardian,
    #[msg("Người ký không có quyền huỷ đề xuất này")]
    NotAllowedToCancel,
    #[msg("Guard đang Lockdown")]
    GuardLocked,
    #[msg("Guard không ở Lockdown")]
    GuardNotLocked,
    #[msg("Đề xuất không còn ở trạng thái chờ")]
    NotPending,
    #[msg("Đề xuất thuộc epoch cũ, đã mất hiệu lực")]
    StaleProposal,
    #[msg("Chưa tới giờ thực thi")]
    TooEarly,
    #[msg("Chưa đủ phiếu guardian")]
    NotEnoughApprovals,
    #[msg("Guardian này đã duyệt đề xuất")]
    AlreadyApproved,
    #[msg("Operator không hợp lệ")]
    InvalidOperator,
    #[msg("Danh sách guardian không hợp lệ (1 đến 5, không trùng, không trùng operator)")]
    InvalidGuardians,
    #[msg("Threshold phải từ 1 đến số guardian")]
    InvalidThreshold,
    #[msg("operator_delay nằm ngoài giới hạn")]
    InvalidOperatorDelay,
    #[msg("guardian_delay nằm ngoài giới hạn")]
    InvalidGuardianDelay,
    #[msg("Hành động không được phép trong chế độ hoặc với người đề xuất này")]
    ActionNotAllowed,
    #[msg("Hành động chưa được hỗ trợ ở phiên bản này")]
    ActionNotSupported,
    #[msg("Tràn số")]
    Overflow,
    #[msg("Người ký không phải authority hiện tại")]
    NotCurrentAuthority,
    #[msg("Account đích sai owner, sai loại hoặc không khớp hành động")]
    InvalidTargetAccount,
    #[msg("Thiếu account cần cho hành động")]
    MissingAccount,
    #[msg("Buffer phải có authority là Authority PDA từ lúc đề xuất")]
    BufferNotFrozen,
    #[msg("Đọc lại sau CPI: authority chưa đổi như mong đợi")]
    AuthorityNotChanged,
    #[msg("Thoát lockdown phải kèm operator mới, khác operator hiện tại")]
    UnlockNeedsNewOperator,
    #[msg("Ngưỡng đường nhanh phải là 0, hoặc từ max(2, threshold) đến số guardian")]
    InvalidFastTrackThreshold,
}
