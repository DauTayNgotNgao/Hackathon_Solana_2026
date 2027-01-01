//! Sinh khoá Falcon-512 cho guardian (T3.1).
//!
//! - Khoá riêng ghi vào `<local>/secrets/falcon/<tên>.key` (quyền 600 trên Unix), không bao giờ in ra màn hình.
//!   Mặc định mã hoá bằng mật khẩu (Argon2id, XChaCha20-Poly1305).
//! - Phần công khai (khoá công khai, identity Vector, địa chỉ Vector) ghi vào `<local>/keys/<tên>.pub.json` và in ra,
//!   để đưa địa chỉ Vector vào danh sách guardian khi tạo Guard.
//! - Không ghi đè khoá đã có.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use chacha20poly1305::aead::{rand_core::RngCore, Aead, AeadCore, KeyInit, OsRng, Payload};
use chacha20poly1305::XChaCha20Poly1305;
use pqcrypto_falcon::falcon512;
use pqcrypto_traits::sign::{PublicKey as _, SecretKey as _};
use sha2::{Digest, Sha256};
use vector_falcon512::{prepare, ID as FALCON512};
use vector_signer::find_vector_pda;
use zeroize::Zeroizing;

pub const PUBLIC_KEY_LEN: usize = 897;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicInfo {
    pub name: String,
    pub public_key: Vec<u8>,
    pub identity: Vec<u8>,
    pub vector_address: String,
}

impl PublicInfo {
    pub fn from_public_key(name: &str, public_key: &[u8]) -> Result<Self, String> {
        let wire: [u8; PUBLIC_KEY_LEN] =
            public_key.try_into().map_err(|_| format!("khoá công khai phải dài {PUBLIC_KEY_LEN} byte"))?;
        let identity = prepare(&wire).map_err(|e| format!("khoá công khai không hợp lệ: {e:?}"))?;
        let (vector, _) = find_vector_pda(&FALCON512, &identity);
        Ok(Self { name: name.to_string(), public_key: public_key.to_vec(), identity: identity.to_vec(), vector_address: vector.to_string() })
    }

    pub fn to_json(&self) -> String {
        format!(
            "{{\n  \"name\": \"{}\",\n  \"scheme\": \"falcon512\",\n  \"verifier\": \"{}\",\n  \"vector_address\": \"{}\",\n  \"public_key_sha256\": \"{}\",\n  \"public_key_hex\": \"{}\",\n  \"identity_hex\": \"{}\"\n}}\n",
            self.name,
            FALCON512,
            self.vector_address,
            hex(&Sha256::digest(&self.public_key)),
            hex(&self.public_key),
            hex(&self.identity),
        )
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Tên chỉ gồm chữ thường, số, `-`, `_` để không thoát ra ngoài thư mục.
pub fn check_name(name: &str) -> Result<(), String> {
    let ok = !name.is_empty()
        && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    if ok { Ok(()) } else { Err("tên chỉ gồm a-z, 0-9, '-', '_' (tối đa 64 ký tự)".into()) }
}

pub fn secret_path(local: &Path, name: &str) -> PathBuf {
    local.join("secrets").join("falcon").join(format!("{name}.key"))
}

pub fn public_path(local: &Path, name: &str) -> PathBuf {
    local.join("keys").join(format!("{name}.pub.json"))
}

/// Thư mục dữ liệu: `LOCAL_DIR` nếu có, không thì `local/` ở gốc repo (thư mục cha gần nhất có `.git`).
pub fn local_dir(env: Option<String>, cwd: &Path) -> PathBuf {
    if let Some(dir) = env.filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    let mut dir = Some(cwd);
    while let Some(d) = dir {
        if d.join(".git").exists() {
            return d.join("local");
        }
        dir = d.parent();
    }
    cwd.join("local")
}

const HEADER: &str = "falcon-key-v1 argon2id m=65536 t=3 p=1 xchacha20poly1305";
pub const MIN_PASSPHRASE: usize = 12;

fn unhex(s: Option<&str>) -> Result<Vec<u8>, String> {
    let s = s.ok_or("file khoá thiếu dòng")?.trim().as_bytes();
    let digit = |b: u8| (b as char).to_digit(16).map(|d| d as u8).ok_or("file khoá hỏng");
    if s.len() % 2 != 0 {
        return Err("file khoá hỏng".into());
    }
    s.chunks(2).map(|c| Ok(digit(c[0])? << 4 | digit(c[1])?)).collect()
}

fn cipher(passphrase: &str, salt: &[u8]) -> Result<XChaCha20Poly1305, String> {
    let params = argon2::Params::new(65_536, 3, 1, Some(32)).map_err(|e| e.to_string())?;
    let mut key = Zeroizing::new([0u8; 32]);
    argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), salt, key.as_mut())
        .map_err(|e| e.to_string())?;
    Ok(XChaCha20Poly1305::new(key.as_ref().into()))
}

/// Khoá công khai và dòng đầu được xác thực cùng, nên sửa chúng thì không mở được file.
fn bound(public_key: &[u8]) -> Vec<u8> {
    [HEADER.as_bytes(), public_key].concat()
}

/// Nội dung file khoá. Có mật khẩu: header, salt, nonce, khoá riêng đã mã hoá, khoá công khai.
/// Không mật khẩu: khoá riêng, khoá công khai. Mọi dòng sau header là hex.
fn key_file(sk: &falcon512::SecretKey, pk: &falcon512::PublicKey, passphrase: Option<&str>) -> Result<Zeroizing<String>, String> {
    let Some(passphrase) = passphrase else {
        return Ok(Zeroizing::new(format!("{}\n{}\n", hex(sk.as_bytes()), hex(pk.as_bytes()))));
    };
    if passphrase.chars().count() < MIN_PASSPHRASE {
        return Err(format!("mật khẩu phải có ít nhất {MIN_PASSPHRASE} ký tự"));
    }
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let aad = bound(pk.as_bytes());
    let sealed = cipher(passphrase, &salt)?
        .encrypt(&nonce, Payload { msg: sk.as_bytes(), aad: &aad })
        .map_err(|_| "không mã hoá được khoá")?;
    Ok(Zeroizing::new(format!("{HEADER}\n{}\n{}\n{}\n{}\n", hex(&salt), hex(&nonce), hex(&sealed), hex(pk.as_bytes()))))
}

/// Chỉ tạo file mới, quyền 600 trên Unix.
fn write_secret(path: &Path, text: &str) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|e| format!("không tạo được {}: {e}", path.display()))?;
    file.write_all(text.as_bytes()).and_then(|_| file.sync_all()).map_err(|e| e.to_string())
}

/// Hỏi mật khẩu trên terminal, không hiện ra. Script đặt biến môi trường `FALCON_PASSPHRASE`.
pub fn ask_passphrase(prompt: &str) -> Result<Zeroizing<String>, String> {
    if let Ok(given) = std::env::var("FALCON_PASSPHRASE") {
        return Ok(Zeroizing::new(given));
    }
    rpassword::prompt_password(prompt).map(Zeroizing::new).map_err(|e| format!("không đọc được mật khẩu: {e}"))
}

/// Hỏi mật khẩu mới, hai lần.
pub fn new_passphrase() -> Result<Zeroizing<String>, String> {
    let first = ask_passphrase(&format!("Mật khẩu mới cho file khoá (ít nhất {MIN_PASSPHRASE} ký tự): "))?;
    if ask_passphrase("Gõ lại mật khẩu: ")? != first {
        return Err("hai lần gõ không giống nhau".into());
    }
    Ok(first)
}

/// Sinh khoá mới bằng nguồn ngẫu nhiên của hệ điều hành. Trả về phần công khai; khoá riêng chỉ nằm trong file.
pub fn generate(local: &Path, name: &str, passphrase: Option<&str>) -> Result<PublicInfo, String> {
    check_name(name)?;
    let secret = secret_path(local, name);
    let public = public_path(local, name);
    if secret.exists() || public.exists() {
        return Err(format!("khoá \"{name}\" đã có; không ghi đè. Chọn tên khác hoặc tự xoá file cũ."));
    }
    let (pk, sk) = falcon512::keypair();
    let info = PublicInfo::from_public_key(name, pk.as_bytes())?;
    let text = key_file(&sk, &pk, passphrase)?;

    fs::create_dir_all(secret.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::create_dir_all(public.parent().unwrap()).map_err(|e| e.to_string())?;
    write_secret(&secret, &text)?;
    fs::write(&public, info.to_json()).map_err(|e| e.to_string())?;
    Ok(info)
}

/// Đọc khoá. `passphrase` chỉ được gọi khi file có mã hoá.
pub fn read_secret(
    path: &Path,
    passphrase: impl FnOnce() -> Result<Zeroizing<String>, String>,
) -> Result<(falcon512::SecretKey, falcon512::PublicKey), String> {
    let text = Zeroizing::new(fs::read_to_string(path).map_err(|e| e.to_string())?);
    let mut lines = text.lines().peekable();
    let encrypted = lines.peek().is_some_and(|l| l.starts_with("falcon-key-"));
    let (secret, public) = if encrypted {
        if lines.next() != Some(HEADER) {
            return Err("file khoá thuộc phiên bản khác, công cụ này không đọc được".into());
        }
        let (salt, nonce) = (unhex(lines.next())?, unhex(lines.next())?);
        let (sealed, public) = (unhex(lines.next())?, unhex(lines.next())?);
        if nonce.len() != 24 {
            return Err("file khoá hỏng".into());
        }
        let secret = cipher(&passphrase()?, &salt)?
            .decrypt(nonce.as_slice().into(), Payload { msg: &sealed, aad: &bound(&public) })
            .map_err(|_| "sai mật khẩu hoặc file khoá bị sửa")?;
        (Zeroizing::new(secret), public)
    } else {
        (Zeroizing::new(unhex(lines.next())?), unhex(lines.next())?)
    };
    let sk = falcon512::SecretKey::from_bytes(&secret).map_err(|e| format!("{e:?}"))?;
    let pk = falcon512::PublicKey::from_bytes(&public).map_err(|e| format!("{e:?}"))?;
    Ok((sk, pk))
}

/// Đặt mật khẩu cho một file khoá chưa mã hoá. File mới được đọc lại thử trước khi thay file cũ.
pub fn encrypt_existing(local: &Path, name: &str, passphrase: &str) -> Result<(), String> {
    check_name(name)?;
    let path = secret_path(local, name);
    let (sk, pk) = read_secret(&path, || Err("file khoá này đã có mật khẩu".into()))?;
    let next = path.with_extension("key.new");
    write_secret(&next, &key_file(&sk, &pk, Some(passphrase))?)?;
    let (again, _) = read_secret(&next, || Ok(Zeroizing::new(passphrase.to_string())))?;
    if again.as_bytes() != sk.as_bytes() {
        return Err(format!("file mới đọc lại không khớp; giữ nguyên file cũ, xem {}", next.display()));
    }
    fs::rename(&next, &path).map_err(|e| e.to_string())
}
