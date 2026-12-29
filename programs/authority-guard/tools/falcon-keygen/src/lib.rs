//! Sinh khoá Falcon-512 cho guardian (T3.1).
//!
//! - Khoá riêng ghi vào `<local>/secrets/falcon/<tên>.key` (quyền 600 trên Unix), không bao giờ in ra màn hình.
//! - Phần công khai (khoá công khai, identity Vector, địa chỉ Vector) ghi vào `<local>/keys/<tên>.pub.json` và in ra,
//!   để đưa địa chỉ Vector vào danh sách guardian khi tạo Guard.
//! - Không ghi đè khoá đã có.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use pqcrypto_falcon::falcon512;
use pqcrypto_traits::sign::{PublicKey as _, SecretKey as _};
use sha2::{Digest, Sha256};
use vector_falcon512::{prepare, ID as FALCON512};
use vector_signer::find_vector_pda;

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

/// Sinh khoá mới bằng nguồn ngẫu nhiên của hệ điều hành. Trả về phần công khai; khoá riêng chỉ nằm trong file.
pub fn generate(local: &Path, name: &str) -> Result<PublicInfo, String> {
    check_name(name)?;
    let secret = secret_path(local, name);
    let public = public_path(local, name);
    if secret.exists() || public.exists() {
        return Err(format!("khoá \"{name}\" đã có; không ghi đè. Chọn tên khác hoặc tự xoá file cũ."));
    }
    let (pk, sk) = falcon512::keypair();
    let info = PublicInfo::from_public_key(name, pk.as_bytes())?;

    fs::create_dir_all(secret.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::create_dir_all(public.parent().unwrap()).map_err(|e| e.to_string())?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&secret).map_err(|e| format!("không tạo được {}: {e}", secret.display()))?;
    // Dòng 1: khoá riêng (hex); dòng 2: khoá công khai (hex), để ký mà không cần file .pub.json.
    writeln!(file, "{}\n{}", hex(sk.as_bytes()), hex(pk.as_bytes())).map_err(|e| e.to_string())?;
    fs::write(&public, info.to_json()).map_err(|e| e.to_string())?;
    Ok(info)
}

pub fn read_secret(path: &Path) -> Result<(falcon512::SecretKey, falcon512::PublicKey), String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut lines = text.lines();
    let parse = |s: Option<&str>| -> Result<Vec<u8>, String> {
        let s = s.ok_or("file khoá thiếu dòng")?.trim();
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|e| e.to_string())).collect()
    };
    let sk = falcon512::SecretKey::from_bytes(&parse(lines.next())?).map_err(|e| format!("{e:?}"))?;
    let pk = falcon512::PublicKey::from_bytes(&parse(lines.next())?).map_err(|e| format!("{e:?}"))?;
    Ok((sk, pk))
}
