//! Kiểm tra trước khi ký. Program kiểm lại tất cả; ở đây để guardian biết sớm và không ký nhầm.
use solana_address::Address;
use solana_instruction::Instruction;

use crate::guard::{self, show, Action, Guard, Proposal};

/// Việc sắp ký: nội dung cho người đọc, địa chỉ phải gõ lại 4 ký tự cuối, và lệnh gửi qua Vector.
#[derive(Debug)]
pub struct Plan {
    pub lines: Vec<String>,
    pub subject: String,
    pub instruction: Instruction,
}

fn member(guard: &Guard, me: &Address) -> Result<usize, String> {
    guard.index_of(me).ok_or_else(|| format!("{me} không phải guardian của Guard này"))
}

pub fn lockdown(at: &Address, guard: &Guard, me: &Address) -> Result<Plan, String> {
    member(guard, me)?;
    if guard.locked() {
        return Err("Guard đã lockdown rồi".into());
    }
    Ok(Plan {
        lines: vec![
            format!("Bật lockdown cho Guard {at}"),
            format!("Operator {} không làm được gì cho tới khi các guardian Unlock", show(&guard.operator)),
            "Mọi đề xuất đang chờ mất hiệu lực".into(),
        ],
        subject: at.to_string(),
        instruction: guard::lockdown(at, me),
    })
}

pub fn unlock(at: &Address, guard: &Guard, me: &Address, payer: &Address, new_operator: &Address) -> Result<Plan, String> {
    member(guard, me)?;
    if !guard.locked() {
        return Err("Guard chưa lockdown, không có gì để Unlock".into());
    }
    let key = new_operator.to_bytes();
    if key == [0; 32] {
        return Err("operator mới không hợp lệ".into());
    }
    if key == guard.operator {
        return Err("đây là operator hiện tại, khoá này coi như đã lộ; hãy dùng một khoá mới".into());
    }
    if guard.index_of(new_operator).is_some() {
        return Err("operator không được đồng thời là guardian".into());
    }
    let action = Action::Unlock { new_operator: Some(key) };
    let mut lines = vec![format!("Đề xuất #{} cho Guard {at}, tính luôn là phiếu của bạn", guard.proposal_count)];
    lines.extend(action.describe());
    Ok(Plan {
        lines,
        subject: new_operator.to_string(),
        instruction: guard::propose(at, guard.proposal_count, me, payer, &action),
    })
}

/// Chuyển hẳn một quyền ra khỏi Guard khi đang lockdown, ví dụ Guard không còn đáng tin.
pub fn move_out(at: &Address, guard: &Guard, me: &Address, payer: &Address, action: Action) -> Result<Plan, String> {
    member(guard, me)?;
    if !guard.locked() {
        return Err("guardian chỉ đề xuất được khi Guard đang lockdown".into());
    }
    let next = action.subject().ok_or("thiếu chủ mới")?;
    if next == [0; 32] || next == guard::authority_address(at).to_bytes() {
        return Err("chủ mới không hợp lệ".into());
    }
    if next == guard.operator {
        return Err("chủ mới là operator hiện tại, khoá này coi như đã lộ; hãy dùng một khoá mới".into());
    }
    let mut lines = vec![format!("Đề xuất #{} cho Guard {at}, tính luôn là phiếu của bạn", guard.proposal_count)];
    lines.extend(action.describe());
    lines.push("CHÚ Ý: quyền này RỜI KHỎI Guard. Sau đó chủ mới dùng được ngay, không còn time lock hay guardian".into());
    Ok(Plan {
        lines,
        subject: show(&next),
        instruction: guard::propose(at, guard.proposal_count, me, payer, &action),
    })
}

fn about(at: &Address, index: u64, p: &Proposal, verb: &str) -> Vec<String> {
    let mut lines = vec![format!("{verb} đề xuất #{index} của Guard {at}")];
    lines.push(format!("Người đề xuất: {} ({})", show(&p.proposer), if p.by_guardian { "guardian" } else { "operator" }));
    lines.extend(p.action.describe());
    lines
}

fn subject(at: &Address, index: u64, p: &Proposal) -> String {
    p.action.subject().map_or_else(|| guard::proposal_address(at, index).to_string(), |k| show(&k))
}

pub fn approve(at: &Address, guard: &Guard, me: &Address, index: u64, p: &Proposal) -> Result<Plan, String> {
    let i = member(guard, me)?;
    if !p.live(guard) {
        return Err(format!("đề xuất #{index} không còn hiệu lực"));
    }
    if p.approvals & (1 << i) != 0 {
        return Err("khoá này đã duyệt đề xuất này rồi".into());
    }
    let mut lines = about(at, index, p, "Duyệt");
    let have = p.approvals.count_ones();
    if p.by_guardian {
        lines.push(format!("Đã có {have}/{} phiếu", guard.guardian_threshold));
    } else {
        match guard.fast_track_votes(&p.action).map(u32::from) {
            Some(need) if have + 1 >= need => {
                lines.push(format!("CHÚ Ý: phiếu này đủ {need} phiếu, đề xuất chạy được NGAY, không chờ time lock"))
            }
            Some(need) => lines.push(format!("Đã có {have}/{need} phiếu để chạy ngay, không chờ time lock")),
            None => lines.push("Guard chỉ có 1 guardian: đề xuất vẫn phải chờ hết time lock".into()),
        }
    }
    Ok(Plan { lines, subject: subject(at, index, p), instruction: guard::vote("approve", at, index, me) })
}

pub fn cancel(at: &Address, guard: &Guard, me: &Address, index: u64, p: &Proposal) -> Result<Plan, String> {
    member(guard, me)?;
    if p.status != 0 {
        return Err(format!("đề xuất #{index} không còn chờ"));
    }
    if p.by_guardian && p.proposer != me.to_bytes() {
        return Err("chỉ huỷ được đề xuất của operator hoặc của chính mình".into());
    }
    Ok(Plan { lines: about(at, index, p, "Huỷ"), subject: subject(at, index, p), instruction: guard::vote("cancel", at, index, me) })
}

/// 4 ký tự cuối, phân biệt hoa thường.
pub fn confirmed(typed: &str, subject: &str) -> bool {
    typed.trim() == &subject[subject.len() - 4..]
}
