use std::fs;

use falcon_keygen::{check_name, encrypt_existing, generate, local_dir, public_path, read_secret, secret_path, PublicInfo};
use pqcrypto_falcon::falcon512;
use pqcrypto_traits::sign::{DetachedSignature as _, PublicKey as _};

fn temp(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("falcon-keygen-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

#[test]
fn sinh_khoa_ghi_rieng_khoa_rieng_va_phan_cong_khai() {
    let local = temp("new");
    let info = generate(&local, "guardian-1", None).unwrap();
    let secret = secret_path(&local, "guardian-1");
    let public = fs::read_to_string(public_path(&local, "guardian-1")).unwrap();
    assert!(secret.starts_with(local.join("secrets")));
    assert!(public.contains(&info.vector_address));
    let (sk, pk) = read_secret(&secret, || panic!("không được hỏi mật khẩu")).unwrap();
    // File công khai không chứa khoá riêng.
    assert!(!public.contains(&falcon_keygen::hex(pqcrypto_traits::sign::SecretKey::as_bytes(&sk))));
    // Phần công khai tính lại từ khoá trong file khoá riêng khớp, và chữ ký kiểm được.
    assert_eq!(PublicInfo::from_public_key("guardian-1", pk.as_bytes()).unwrap(), info);
    let sig = falcon512::detached_sign(b"vector:test", &sk);
    assert!(falcon512::verify_detached_signature(&sig, b"vector:test", &pk).is_ok());
    assert_eq!(sig.as_bytes()[0], 0x39);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&secret).unwrap().permissions().mode() & 0o777, 0o600);
    }
    fs::remove_dir_all(&local).unwrap();
}

#[test]
fn khong_ghi_de_khoa_da_co() {
    let local = temp("dup");
    let first = generate(&local, "g", None).unwrap();
    assert!(generate(&local, "g", None).is_err());
    assert!(fs::read_to_string(public_path(&local, "g")).unwrap().contains(&first.vector_address));
    fs::remove_dir_all(&local).unwrap();
}

#[test]
fn ten_khong_duoc_thoat_ra_ngoai_thu_muc() {
    for bad in ["../x", "a/b", "", "A", "x.key"] {
        assert!(check_name(bad).is_err(), "{bad}");
    }
    assert!(check_name("guardian_2-b").is_ok());
}

#[test]
fn khoa_demo_cua_console_cho_dung_dia_chi_vector() {
    // Khoá công khai demo (web/console/lib/drill-key.ts) phải ra đúng địa chỉ Vector mà Console dùng.
    let hex = std::env::var("DEMO_PUBLIC_KEY_HEX").unwrap_or_default();
    if hex.is_empty() {
        return;
    }
    let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
    let info = PublicInfo::from_public_key("demo", &bytes).unwrap();
    assert_eq!(info.vector_address, "BZ7LBNq5C4oLAS2PiFcwmnAeTXCkBPuVabdY2ZhhKixP");
}

#[test]
fn local_dir_mac_dinh_la_local_o_goc_repo() {
    let root = temp("root");
    fs::create_dir_all(root.join(".git")).unwrap();
    fs::create_dir_all(root.join("a/b")).unwrap();
    assert_eq!(local_dir(None, &root.join("a/b")), root.join("local"));
    assert_eq!(local_dir(Some("/x/y".into()), &root), std::path::PathBuf::from("/x/y"));
    fs::remove_dir_all(&root).unwrap();
}

const PASS: &str = "mật khẩu đủ dài";

fn pass(p: &str) -> impl FnOnce() -> Result<zeroize::Zeroizing<String>, String> + '_ {
    move || Ok(zeroize::Zeroizing::new(p.to_string()))
}

#[test]
fn khoa_co_mat_khau_chi_mo_duoc_bang_dung_mat_khau() {
    let local = temp("enc");
    assert!(generate(&local, "g", Some("ngắn")).is_err());
    assert!(!secret_path(&local, "g").exists());
    let info = generate(&local, "g", Some(PASS)).unwrap();
    let path = secret_path(&local, "g");
    let (sk, pk) = read_secret(&path, pass(PASS)).unwrap();
    assert_eq!(PublicInfo::from_public_key("g", pk.as_bytes()).unwrap(), info);
    let sig = falcon512::detached_sign(b"x", &sk);
    assert!(falcon512::verify_detached_signature(&sig, b"x", &pk).is_ok());
    assert!(read_secret(&path, pass("mật khẩu sai rồi")).is_err());

    // File không chứa khoá riêng dạng thường; sửa bất kỳ dòng nào cũng không mở được.
    let text = fs::read_to_string(&path).unwrap();
    let raw = falcon_keygen::hex(pqcrypto_traits::sign::SecretKey::as_bytes(&sk));
    assert!(!text.contains(&raw[..64]));
    for line in 0..5 {
        let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
        let last = lines[line].pop().unwrap();
        lines[line].push(if last == '0' { '1' } else { '0' });
        fs::write(&path, lines.join("\n")).unwrap();
        assert!(read_secret(&path, pass(PASS)).is_err(), "dòng {line}");
    }
    fs::remove_dir_all(&local).unwrap();
}

#[test]
fn dat_mat_khau_cho_khoa_cu() {
    let local = temp("old");
    let info = generate(&local, "g", None).unwrap();
    encrypt_existing(&local, "g", PASS).unwrap();
    let path = secret_path(&local, "g");
    assert!(fs::read_to_string(&path).unwrap().starts_with("falcon-key-v1"));
    let (_, pk) = read_secret(&path, pass(PASS)).unwrap();
    assert_eq!(PublicInfo::from_public_key("g", pk.as_bytes()).unwrap(), info);
    assert!(encrypt_existing(&local, "g", PASS).is_err(), "đã có mật khẩu");
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1, "không để lại file tạm");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
    fs::remove_dir_all(&local).unwrap();
}
