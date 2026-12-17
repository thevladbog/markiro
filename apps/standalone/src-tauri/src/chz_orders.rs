use markiro_proto::{chz_aggregation::Environment, chz_orders::Order};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    device::DeviceState,
    host_client::HostResponse,
    office_files::{OfficeFilesState, SavedFolder},
};

#[cfg(any(test, windows))]
mod api;
mod export;
#[cfg_attr(not(windows), allow(dead_code))]
mod journal;
pub(crate) mod printing;
pub(crate) use journal::Journal;
#[cfg(windows)]
pub(crate) use journal::{DirectReceipt, Ledger};
#[cfg(any(test, windows))]
mod payload;
#[cfg(windows)]
pub(crate) mod windows;

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Error {
    Local {
        code: String,
    },
    Host {
        host: HostResponse,
    },
    #[cfg(windows)]
    Unrecorded {
        code: &'static str,
        #[serde(rename = "remoteOrderId")]
        remote_order_id: Uuid,
    },
}

impl From<&'static str> for Error {
    fn from(code: &'static str) -> Self {
        Self::Local { code: code.into() }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct Connection {
    pub(crate) environment: Environment,
    pub(crate) thumbprint: String,
    pub(crate) use_power_of_attorney: bool,
    pub(crate) oms_id: Uuid,
    oms_connection: Uuid,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExportFormat {
    Csv,
    Txt,
}

const ORDER_ROUTE: &str = "/v1/office/chz-orders";

pub(crate) fn is_detail_route(path: &str) -> bool {
    path.starts_with("/v1/office/chz-orders/")
}

struct Office<'a> {
    device: &'a DeviceState,
    token: &'a str,
    route: String,
    #[cfg(windows)]
    id: Uuid,
}

impl<'a> Office<'a> {
    fn new(device: &'a DeviceState, token: &'a str, id: Uuid) -> Self {
        Self {
            device,
            token,
            route: format!("{ORDER_ROUTE}/{id}"),
            #[cfg(windows)]
            id,
        }
    }

    async fn get<T: serde::de::DeserializeOwned>(&self, route: &str) -> Result<T, Error> {
        request(self.device, self.token, "GET", route, None).await
    }

    async fn order(&self) -> Result<Order, Error> {
        self.get(&self.route).await
    }
}

async fn request<T: serde::de::DeserializeOwned>(
    device: &DeviceState,
    token: &str,
    method: &str,
    path: &str,
    body: Option<&serde_json::Value>,
) -> Result<T, Error> {
    let response = device
        .request_within(method, path, body, Some(token), None)
        .await
        .map_err(|error| error.code())?;
    if response.status != 200 {
        return Err(Error::Host { host: response });
    }
    serde_json::from_value(response.body.ok_or("invalid_response")?)
        .map_err(|_| "invalid_response".into())
}

#[tauri::command]
pub(crate) async fn chz_order_check_connection(
    state: tauri::State<'_, DeviceState>,
    office_token: String,
    connection: Connection,
) -> Result<(), Error> {
    #[cfg(windows)]
    {
        windows::check_connection(&state, &office_token, &connection).await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, office_token, connection);
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_order_submit(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    order_id: Uuid,
    connection: Connection,
) -> Result<Order, Error> {
    #[cfg(windows)]
    {
        Office::new(&state, &office_token, order_id)
            .submit(&journal, &connection)
            .await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, journal, office_token, order_id, connection);
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_order_replay(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    order_id: Uuid,
) -> Result<Order, Error> {
    #[cfg(windows)]
    {
        Office::new(&state, &office_token, order_id)
            .replay_pending(&journal)
            .await
    }
    #[cfg(not(windows))]
    {
        let _ = (state, journal, office_token, order_id);
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_order_refresh(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    order_id: Uuid,
    connection: Connection,
    remote_order_id: Option<Uuid>,
) -> Result<Order, Error> {
    #[cfg(windows)]
    {
        Office::new(&state, &office_token, order_id)
            .refresh(&journal, &connection, remote_order_id)
            .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            journal,
            office_token,
            order_id,
            connection,
            remote_order_id,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_order_receive(
    state: tauri::State<'_, DeviceState>,
    journal: tauri::State<'_, Journal>,
    office_token: String,
    order_id: Uuid,
    connection: Connection,
    recovery_only: Option<bool>,
) -> Result<Order, Error> {
    #[cfg(windows)]
    {
        Office::new(&state, &office_token, order_id)
            .receive(&journal, &connection, recovery_only.unwrap_or(false))
            .await
    }
    #[cfg(not(windows))]
    {
        let _ = (
            state,
            journal,
            office_token,
            order_id,
            connection,
            recovery_only,
        );
        Err("windows_required".into())
    }
}

#[tauri::command]
pub(crate) async fn chz_order_export(
    state: tauri::State<'_, DeviceState>,
    files: tauri::State<'_, OfficeFilesState>,
    office_token: String,
    order_id: Uuid,
    format: ExportFormat,
    full: bool,
) -> Result<SavedFolder, Error> {
    Office::new(&state, &office_token, order_id)
        .export(files, format, full)
        .await
}
