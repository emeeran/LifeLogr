//! A no-op transport for transport-free sync commands (encryption, app
//! lock, the notify plan, wipe): the core's dispatch signature requires a
//! transport, and these commands never touch the network.

use lifelogr_mobile_core::sync::transport::SyncTransport;
use serde_json::Value;

pub struct NoopTransport;

impl SyncTransport for NoopTransport {
    fn post_json(
        &self,
        _url: &str,
        _headers: &[(String, String)],
        _body: &Value,
    ) -> Result<(u16, Value), String> {
        Err("this command does not use the network".to_string())
    }

    fn get_binary(
        &self,
        _url: &str,
        _headers: &[(String, String)],
    ) -> Result<(u16, String, Vec<(String, String)>, Vec<u8>), String> {
        Err("this command does not use the network".to_string())
    }
}
