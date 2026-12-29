//! Ký Falcon qua Vector (Verify → Advance → Passthrough), rồi ký Ed25519 của ví trả phí.
use ed25519_dalek::{Signer, SigningKey};
use falcon_keygen::PublicInfo;
use pqcrypto_falcon::falcon512;
use pqcrypto_traits::sign::{DetachedSignature, PublicKey as _};
use serde_json::Value;
use solana_address::Address;
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_message::legacy::Message;
use vector_falcon512::Falcon512;
use vector_signer::{execute, Account as Vector, Options, DEFAULT_VALID_SLOTS};

pub const LEGACY_TX_LIMIT: usize = 1_232;

pub struct Guardian {
    sk: falcon512::SecretKey,
    key: Falcon512,
    pub address: Address,
}

impl Guardian {
    pub fn new(name: &str, sk: falcon512::SecretKey, pk: &falcon512::PublicKey) -> Result<Self, String> {
        let probe = falcon512::detached_sign(b"falcon-guardian", &sk);
        falcon512::verify_detached_signature(&probe, b"falcon-guardian", pk).map_err(|_| "khoá riêng và khoá công khai trong file không khớp")?;
        let info = PublicInfo::from_public_key(name, pk.as_bytes())?;
        let wire: &[u8; 897] = pk.as_bytes().try_into().map_err(|_| "khoá công khai sai cỡ")?;
        let key = Falcon512::try_from(wire).map_err(|_| "khoá công khai không hợp lệ")?;
        Ok(Self { sk, key, address: info.vector_address.parse().map_err(|_| "địa chỉ Vector sai")? })
    }

    /// `slot` là slot lúc đọc nonce; chữ ký hết hạn sau khoảng 2 phút.
    pub fn sign(&self, nonce: [u8; 32], slot: u64, payer: &Address, inner: Instruction) -> Result<Vec<Instruction>, String> {
        let options = Options { before: &[], after: &[], valid_until: slot + DEFAULT_VALID_SLOTS };
        let mut last = String::new();
        // Chữ ký Falcon nén có cỡ ngẫu nhiên; hiếm khi dài quá mức verifier nhận, ký lại là được.
        for _ in 0..5 {
            let mut signers = [Vector::new(self.key.clone())
                .at(nonce, ())
                .sign_with(|m: &[u8]| Ok(falcon512::detached_sign(m, &self.sk).as_bytes().to_vec()))];
            match execute(&mut signers, payer, std::slice::from_ref(&inner), &options) {
                Ok(done) => return Ok(done.instructions),
                Err(e) => last = format!("{e:?}"),
            }
        }
        Err(format!("không ký được: {last}"))
    }
}

/// File keypair kiểu Solana CLI: mảng JSON 64 byte.
pub fn parse_payer(text: &str) -> Result<SigningKey, String> {
    let bad = || "file ví trả phí phải là keypair của Solana CLI (mảng 64 byte)".to_string();
    let value: Value = serde_json::from_str(text).map_err(|_| bad())?;
    let bytes: Vec<u8> = value
        .as_array()
        .ok_or_else(bad)?
        .iter()
        .map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()).ok_or_else(bad))
        .collect::<Result<_, _>>()?;
    SigningKey::from_keypair_bytes(&bytes.try_into().map_err(|_| bad())?).map_err(|_| bad())
}

fn short(out: &mut Vec<u8>, mut n: usize) {
    while n >= 0x80 {
        out.push(n as u8 | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

/// Giao dịch legacy đã ký, một chữ ký Ed25519 của ví trả phí.
pub fn wire(payer: &SigningKey, instructions: &[Instruction], blockhash: &str) -> Result<Vec<u8>, String> {
    let address = Address::new_from_array(payer.verifying_key().to_bytes());
    let hash: Hash = blockhash.parse().map_err(|_| "blockhash sai")?;
    let m = Message::new_with_blockhash(instructions, Some(&address), &hash);
    if m.header.num_required_signatures != 1 {
        return Err("giao dịch đòi thêm chữ ký khác".into());
    }
    let mut body = vec![m.header.num_required_signatures, m.header.num_readonly_signed_accounts, m.header.num_readonly_unsigned_accounts];
    short(&mut body, m.account_keys.len());
    m.account_keys.iter().for_each(|k| body.extend_from_slice(k.as_ref()));
    body.extend_from_slice(m.recent_blockhash.as_ref());
    short(&mut body, m.instructions.len());
    for i in &m.instructions {
        body.push(i.program_id_index);
        short(&mut body, i.accounts.len());
        body.extend_from_slice(&i.accounts);
        short(&mut body, i.data.len());
        body.extend_from_slice(&i.data);
    }
    let mut out = vec![1];
    out.extend_from_slice(&payer.sign(&body).to_bytes());
    out.extend_from_slice(&body);
    if out.len() > LEGACY_TX_LIMIT {
        return Err(format!("giao dịch {} byte, quá giới hạn {LEGACY_TX_LIMIT}", out.len()));
    }
    Ok(out)
}
