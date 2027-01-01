use falcon_guardian::guard::*;
use falcon_guardian::plan;
use falcon_guardian::tx::{parse_payer, wire, Guardian, LEGACY_TX_LIMIT};
use pqcrypto_falcon::falcon512;
use serde_json::Value;
use solana_address::Address;

fn addr(n: u8) -> Address {
    Address::new_from_array([n; 32])
}

const AT: u8 = 1;
fn guard(mode: u8) -> Guard {
    let mut guardians = [[0; 32]; 5];
    guardians[0] = [3; 32];
    guardians[1] = [4; 32];
    Guard {
        creator: [9; 32], guard_id: 0, operator: [2; 32], guardians, guardian_count: 2, guardian_threshold: 2,
        operator_delay: 60, guardian_delay: 0, mode, mode_epoch: 1, proposal_count: 7, authority_bump: 1, bump: 1,
        fast_track_threshold: 0,
    }
}

fn proposal(action: Action) -> Proposal {
    Proposal {
        guard: [AT; 32], index: 0, proposer: [3; 32], by_guardian: true, mode_epoch: 1, created_at: 0, eta: 0,
        approvals: 0b01, status: 0, fast_track: false, executed_at: 0, bump: 1, action,
    }
}

fn unlock_to(n: u8) -> Action {
    Action::Unlock { new_operator: Some([n; 32]) }
}

fn idl() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../idl/authority_guard.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn bytes(v: &Value) -> Vec<u8> {
    v.as_array().unwrap().iter().map(|b| b.as_u64().unwrap() as u8).collect()
}

/// Mã lệnh, thứ tự và quyền của account, thứ tự biến thể: khớp IDL của program.
#[test]
fn khop_idl() {
    let idl = idl();
    let (g, me, payer) = (addr(AT), addr(3), addr(8));
    let built = [
        ("lockdown", lockdown(&g, &me)),
        ("propose", propose(&g, 0, &me, &payer, &Action::Noop)),
        ("approve", vote("approve", &g, 0, &me)),
        ("cancel", vote("cancel", &g, 0, &me)),
        ("execute", execute(&g, 0, &Action::Noop, None).unwrap()),
    ];
    for (name, ix) in built {
        let spec = idl["instructions"].as_array().unwrap().iter().find(|i| i["name"] == name).unwrap();
        assert_eq!(ix.data[..8], bytes(&spec["discriminator"]), "{name}");
        let accounts = spec["accounts"].as_array().unwrap();
        assert_eq!(accounts.len(), ix.accounts.len(), "{name}");
        for (a, b) in accounts.iter().zip(&ix.accounts) {
            assert_eq!(a["writable"].as_bool().unwrap_or(false), b.is_writable, "{name} {}", a["name"]);
            assert_eq!(a["signer"].as_bool().unwrap_or(false), b.is_signer, "{name} {}", a["name"]);
        }
    }
    let variants = |ty: &str| -> Vec<String> {
        let t = idl["types"].as_array().unwrap().iter().find(|t| t["name"] == ty).unwrap();
        t["type"]["variants"].as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap().into()).collect()
    };
    let k = [0; 32];
    let actions = [
        Action::Noop,
        Action::UpgradeProgram { program: k, buffer: k, spill: k },
        Action::SetProgramAuthority { program: k, new_authority: k },
        Action::SetTokenAuthority { mint: k, authority_type: TokenAuthority::MintTokens, new_authority: None },
        Action::UpdateConfig { change: Default::default() },
        unlock_to(5),
    ];
    let names = variants("Action");
    assert_eq!(names.len(), actions.len());
    for (i, (name, action)) in names.iter().zip(&actions).enumerate() {
        assert_eq!(borsh::to_vec(action).unwrap()[0] as usize, i);
        assert!(format!("{action:?}").starts_with(name.as_str()));
    }
    for (i, name) in variants("TokenAuthority").iter().enumerate() {
        let t: TokenAuthority = borsh::from_slice(&[i as u8]).unwrap();
        assert_eq!(&format!("{t:?}"), name);
    }
}

#[test]
fn doc_account_va_tu_choi_account_la() {
    let idl = idl();
    let disc = |n: &str| bytes(&idl["accounts"].as_array().unwrap().iter().find(|a| a["name"] == n).unwrap()["discriminator"]);
    let mut g = disc("Guard");
    g.extend(borsh::to_vec(&guard(1)).unwrap());
    assert_eq!(g.len(), GUARD_SIZE);
    assert!(Guard::parse(GUARD_PROGRAM, &g).unwrap().locked());
    assert!(Guard::parse(SYSTEM_PROGRAM, &g).is_err());
    assert!(Guard::parse(GUARD_PROGRAM, &g[..273]).is_err());

    let mut p = disc("Proposal");
    p.extend(borsh::to_vec(&proposal(unlock_to(5))).unwrap());
    p.resize(334, 0);
    assert_eq!(Proposal::parse(GUARD_PROGRAM, &p, &addr(AT), 0).unwrap().action, unlock_to(5));
    assert!(Proposal::parse(GUARD_PROGRAM, &p, &addr(6), 0).is_err());
    assert!(Proposal::parse(GUARD_PROGRAM, &p, &addr(AT), 1).is_err());
    assert!(Proposal::parse(SYSTEM_PROGRAM, &p, &addr(AT), 0).is_err());
}

#[test]
fn chi_guardian_moi_ky_duoc_va_dung_che_do() {
    let at = addr(AT);
    assert!(plan::lockdown(&at, &guard(0), &addr(3)).is_ok());
    assert!(plan::lockdown(&at, &guard(1), &addr(3)).is_err());
    assert!(plan::lockdown(&at, &guard(0), &addr(7)).is_err());
    // Ô trống trong danh sách guardian không phải guardian.
    assert!(plan::lockdown(&at, &guard(0), &addr(0)).is_err());
}

#[test]
fn unlock_bat_buoc_operator_moi() {
    let (at, me, payer) = (addr(AT), addr(3), addr(8));
    let ok = plan::unlock(&at, &guard(1), &me, &payer, &addr(5)).unwrap();
    assert_eq!(ok.subject, addr(5).to_string());
    assert_eq!(ok.instruction.accounts[1].pubkey, proposal_address(&at, 7));
    for bad in [0, 2, 3, 4] {
        assert!(plan::unlock(&at, &guard(1), &me, &payer, &addr(bad)).is_err(), "{bad}");
    }
    assert!(plan::unlock(&at, &guard(0), &me, &payer, &addr(5)).is_err());
}

#[test]
fn chuyen_quyen_khan_cap_chi_khi_lockdown_va_khong_ve_khoa_da_lo() {
    let (at, me, payer) = (addr(AT), addr(3), addr(8));
    let to = |n: Address| Action::SetProgramAuthority { program: [6; 32], new_authority: n.to_bytes() };
    let ok = plan::move_out(&at, &guard(1), &me, &payer, to(addr(5))).unwrap();
    assert_eq!(ok.subject, addr(5).to_string());
    assert!(ok.lines.join("\n").contains("RỜI KHỎI Guard"));
    assert!(plan::move_out(&at, &guard(0), &me, &payer, to(addr(5))).is_err(), "chưa lockdown");
    assert!(plan::move_out(&at, &guard(1), &addr(7), &payer, to(addr(5))).is_err(), "không phải guardian");
    for bad in [addr(0), addr(2), authority_address(&at)] {
        assert!(plan::move_out(&at, &guard(1), &me, &payer, to(bad)).is_err(), "{bad}");
    }
    let drop = Action::SetTokenAuthority { mint: [6; 32], authority_type: TokenAuthority::MintTokens, new_authority: None };
    assert!(plan::move_out(&at, &guard(1), &me, &payer, drop).is_err(), "bỏ quyền vĩnh viễn");
}

#[test]
fn ten_quyen_cua_mint() {
    assert_eq!(TokenAuthority::all().count(), 18);
    assert_eq!(TokenAuthority::parse("minttokens"), Ok(TokenAuthority::MintTokens));
    assert_eq!(TokenAuthority::parse("TokenGroup"), Ok(TokenAuthority::TokenGroup));
    assert!(TokenAuthority::parse("mint").unwrap_err().contains("MintTokens"));
}

#[test]
fn duyet_hien_ro_noi_dung_va_tu_choi_de_xuat_het_hieu_luc() {
    let at = addr(AT);
    let p = proposal(Action::SetProgramAuthority { program: [6; 32], new_authority: [7; 32] });
    let plan = plan::approve(&at, &guard(1), &addr(4), 0, &p).unwrap();
    assert_eq!(plan.subject, addr(7).to_string());
    let text = plan.lines.join("\n");
    assert!(text.contains(&addr(6).to_string()) && text.contains(&addr(7).to_string()));
    assert!(plan::approve(&at, &guard(1), &addr(3), 0, &p).is_err(), "đã duyệt");
    assert!(plan::approve(&at, &guard(1), &addr(4), 0, &Proposal { mode_epoch: 0, ..p.clone() }).is_err());
    assert!(plan::approve(&at, &guard(1), &addr(4), 0, &Proposal { status: 1, ..p }).is_err());
}

#[test]
fn duyet_bao_khi_phieu_nay_du_de_chay_ngay() {
    let at = addr(AT);
    let mut g = guard(0);
    g.guardians[2] = [5; 32];
    g.guardian_count = 3;
    g.fast_track_threshold = 2;
    let upgrade = Action::UpgradeProgram { program: [6; 32], buffer: [7; 32], spill: [8; 32] };
    let by_operator = |action, approvals| Proposal { by_guardian: false, approvals, ..proposal(action) };
    let text = |g: &Guard, p: &Proposal| plan::approve(&at, g, &addr(4), 0, p).unwrap().lines.join("\n");

    assert!(text(&g, &by_operator(upgrade.clone(), 0b001)).contains("NGAY"));
    assert!(text(&g, &by_operator(upgrade.clone(), 0)).contains("0/2"));
    // Hành động khác vẫn cần mọi guardian.
    let give_away = Action::SetProgramAuthority { program: [6; 32], new_authority: [7; 32] };
    assert!(text(&g, &by_operator(give_away.clone(), 0b001)).contains("1/3"));
    assert!(text(&g, &by_operator(give_away, 0b101)).contains("NGAY"));
    g.fast_track_threshold = 0;
    assert!(text(&g, &by_operator(upgrade, 0b001)).contains("1/3"));
}

/// Thứ tự trường của Guard và ConfigChange khớp IDL.
#[test]
fn truong_khop_idl() {
    let idl = idl();
    let fields = |ty: &str| -> Vec<String> {
        let t = idl["types"].as_array().unwrap().iter().find(|t| t["name"] == ty).unwrap();
        t["type"]["fields"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().into()).collect()
    };
    let ours = |text: String| -> Vec<usize> {
        fields(if text.starts_with("Guard") { "Guard" } else { "ConfigChange" })
            .iter()
            .map(|f| text.find(&format!(" {f}: ")).unwrap_or_else(|| panic!("thiếu {f}")))
            .collect()
    };
    for text in [format!("{:?}", guard(0)), format!("{:?}", ConfigChange::default())] {
        assert!(ours(text).is_sorted());
    }
}

#[test]
fn chi_huy_de_xuat_cua_operator_hoac_cua_minh() {
    let at = addr(AT);
    let p = proposal(Action::Noop);
    assert!(plan::cancel(&at, &guard(1), &addr(3), 0, &p).is_ok());
    assert!(plan::cancel(&at, &guard(1), &addr(4), 0, &p).is_err());
    assert!(plan::cancel(&at, &guard(1), &addr(4), 0, &Proposal { by_guardian: false, ..p }).is_ok());
}

#[test]
fn xac_nhan_phan_biet_hoa_thuong() {
    let s = "AphJc8Kn29j1G2z3JihC2cNAnza7hbHiCnc4DUKfJJwf";
    assert!(plan::confirmed("JJwf\n", s));
    for bad in ["jjwf", "", "Jwf", "fJJwf"] {
        assert!(!plan::confirmed(bad, s), "{bad}");
    }
}

/// Giao dịch thật: chữ ký Falcon qua Vector, một chữ ký Ed25519 đúng, vừa giao dịch legacy.
#[test]
fn giao_dich_unlock_vua_legacy() {
    use ed25519_dalek::{Signature, SigningKey, Verifier};
    let payer = SigningKey::from_bytes(&[42; 32]);
    let json = serde_json::to_string(&payer.to_keypair_bytes().to_vec()).unwrap();
    assert_eq!(parse_payer(&json).unwrap().to_bytes(), payer.to_bytes());
    assert!(parse_payer("[1,2,3]").is_err());
    let payer_address = Address::new_from_array(payer.verifying_key().to_bytes());

    let (pk, sk) = falcon512::keypair();
    let me = Guardian::new("g", sk, &pk).unwrap();
    let mut g = guard(1);
    g.guardians[0] = me.address.to_bytes();
    let p = plan::unlock(&addr(AT), &g, &me.address, &payer_address, &addr(5)).unwrap();
    let signed = me.sign([1; 32], 100, &payer_address, p.instruction).unwrap();
    let tx = wire(&payer, &signed, &addr(9).to_string()).unwrap();
    assert!(tx.len() <= LEGACY_TX_LIMIT);
    let signature = Signature::from_slice(&tx[1..65]).unwrap();
    payer.verifying_key().verify(&tx[65..], &signature).unwrap();
}

#[test]
fn file_khoa_ghep_nham_bi_tu_choi() {
    let (_, sk) = falcon512::keypair();
    let (other, _) = falcon512::keypair();
    assert!(Guardian::new("g", sk, &other).is_err());
}
