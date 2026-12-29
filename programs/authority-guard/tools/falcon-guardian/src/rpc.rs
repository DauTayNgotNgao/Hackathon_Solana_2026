//! JSON-RPC tối thiểu. Lỗi không bao giờ in URL, vì URL có thể chứa api-key.
use std::{thread, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use solana_address::Address;

use crate::guard::error_text;

const MAINNET_GENESIS: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

pub struct Rpc {
    url: String,
    agent: ureq::Agent,
}

pub struct AccountData {
    pub owner: String,
    pub data: Vec<u8>,
}

impl Rpc {
    pub fn new(url: &str) -> Self {
        let config = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(20))).http_status_as_error(false).build();
        Self { url: url.to_string(), agent: config.into() }
    }

    pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let mut response = self.agent.post(&self.url).send_json(&body).map_err(|_| format!("không gọi được RPC ({method})"))?;
        let status = response.status().as_u16();
        let value: Value = response.body_mut().read_json().map_err(|_| format!("RPC trả lời sai định dạng ({method}, HTTP {status})"))?;
        if let Some(error) = value.get("error") {
            if let Some(code) = custom_code(&error["data"]["err"]) {
                return Err(format!("program từ chối: {}", error_text(code)));
            }
            return Err(format!("{method}: {}", error["message"].as_str().unwrap_or("lỗi RPC")));
        }
        Ok(value["result"].clone())
    }

    /// Chưa audit: không chạy trên mainnet.
    pub fn refuse_mainnet(&self) -> Result<(), String> {
        let hash = self.call("getGenesisHash", json!([]))?;
        match hash.as_str() {
            None => Err("không xác định được mạng".into()),
            Some(MAINNET_GENESIS) => Err("Authority Guard chưa audit: công cụ này không chạy trên mainnet".into()),
            Some(_) => Ok(()),
        }
    }

    /// Slot của lần đọc và các account (tối đa 100).
    pub fn accounts(&self, addresses: &[Address]) -> Result<(u64, Vec<Option<AccountData>>), String> {
        let list: Vec<String> = addresses.iter().map(|a| a.to_string()).collect();
        let r = self.call("getMultipleAccounts", json!([list, { "encoding": "base64", "commitment": "confirmed" }]))?;
        let slot = r["context"]["slot"].as_u64().ok_or("RPC không trả slot")?;
        let value = r["value"].as_array().filter(|v| v.len() == addresses.len()).ok_or("RPC trả thiếu account")?;
        let mut out = vec![];
        for account in value {
            if account.is_null() {
                out.push(None);
                continue;
            }
            let data = STANDARD.decode(account["data"][0].as_str().unwrap_or("")).map_err(|_| "RPC trả dữ liệu hỏng")?;
            out.push(Some(AccountData { owner: account["owner"].as_str().unwrap_or("").into(), data }));
        }
        Ok((slot, out))
    }

    pub fn blockhash(&self) -> Result<String, String> {
        let r = self.call("getLatestBlockhash", json!([{ "commitment": "confirmed" }]))?;
        r["value"]["blockhash"].as_str().map(str::to_string).ok_or("RPC không trả blockhash".into())
    }

    pub fn simulate(&self, wire: &[u8]) -> Result<u64, String> {
        let config = json!({ "encoding": "base64", "sigVerify": true, "commitment": "confirmed" });
        let r = self.call("simulateTransaction", json!([STANDARD.encode(wire), config]))?;
        let value = &r["value"];
        if value["err"].is_null() {
            return Ok(value["unitsConsumed"].as_u64().unwrap_or(0));
        }
        Err(match custom_code(&value["err"]) {
            Some(code) => format!("program từ chối: {}", error_text(code)),
            None => format!("mô phỏng thất bại: {}", value["err"]),
        })
    }

    /// Gửi rồi chờ xác nhận.
    pub fn send(&self, wire: &[u8]) -> Result<String, String> {
        let config = json!({ "encoding": "base64", "preflightCommitment": "confirmed" });
        let sig = self.call("sendTransaction", json!([STANDARD.encode(wire), config]))?;
        let sig = sig.as_str().ok_or("RPC không trả chữ ký")?.to_string();
        for _ in 0..40 {
            thread::sleep(Duration::from_millis(1_000));
            // Lỗi tạm thời khi hỏi trạng thái không có nghĩa là giao dịch hỏng.
            let Ok(r) = self.call("getSignatureStatuses", json!([[sig]])) else { continue };
            let status = &r["value"][0];
            if !status["err"].is_null() {
                return Err(format!("giao dịch {sig} thất bại: {}", status["err"]));
            }
            if matches!(status["confirmationStatus"].as_str(), Some("confirmed" | "finalized")) {
                return Ok(sig);
            }
        }
        Err(format!("chưa thấy xác nhận cho giao dịch {sig}; chạy lại lệnh status trước khi thử lại"))
    }
}

fn custom_code(err: &Value) -> Option<u64> {
    err["InstructionError"][1]["Custom"].as_u64()
}
