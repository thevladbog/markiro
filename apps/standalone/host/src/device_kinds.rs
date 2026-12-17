//! Which kind of device may call which route (plan ТСД-Х, spec 6.2, decision Д7). The one source:
//! `auth::authenticate` checks it right after it knows the kind, before a handler reads the body.
//! A route that authenticates a device and has no row here is `forbidden` for everybody, so a new
//! route is closed until its row is written (`tests/device_kind_routes.rs` fails first).
//!
//! The office's routes (`/v1/office/*`, `/v1/bootstrap`) are one rule, not a row each: they take a
//! station or an office PC. A handheld's key never opens them, whatever password follows (three
//! identities, `apps/standalone/AGENTS.md`).

use markiro_proto::DeviceKind::{self, Handheld, Office, Station};

use crate::error::ApiError;

/// `(method, route as the router writes it, the kinds that may call it)`.
///
/// A handheld creates, reads and enters shifts on its assigned line.
/// Only the office assigns a line to a handheld.
pub const ROUTE_KINDS: &[(&str, &str, &[DeviceKind])] = &[
    ("GET", "/v1/device", &[Station, Handheld, Office]),
    ("PUT", "/v1/device/line", &[Station]),
    ("GET", "/v1/device/shifts", &[Station, Handheld]),
    ("POST", "/v1/device/shifts", &[Station, Handheld]),
    ("GET", "/v1/device/shift-create-options", &[Handheld]),
    ("POST", "/v1/device/shifts/{id}/enter", &[Station, Handheld]),
    ("POST", "/v1/device/shifts/{id}/leave", &[Station, Handheld]),
    ("POST", "/v1/device/sscc/blocks", &[Station, Handheld]),
    ("POST", "/v1/device/sscc/claim", &[Station, Handheld]),
    ("GET", "/v1/device/sscc/stock/{id}", &[Station, Handheld]),
    ("POST", "/v1/device/sscc/blocks/known", &[Station, Handheld]),
    ("POST", "/v1/device/facts", &[Station, Handheld]),
    ("POST", "/v1/device/pallet-events", &[Station, Handheld]),
    (
        "GET",
        "/v1/device/pallet-events/close-issues/{id}",
        &[Station],
    ),
    ("GET", "/v1/device/box-registry", &[Station, Handheld]),
    ("POST", "/v1/device/disaggregation/lookup", &[Handheld]),
    ("POST", "/v1/device/disaggregation/apply", &[Handheld]),
    ("GET", "/v1/device/org/print", &[Station, Handheld]),
    ("GET", "/v1/device/login-branding", &[Station, Office]),
    (
        "GET",
        "/v1/device/codes/{code_hash}",
        &[Station, Handheld, Office],
    ),
    ("POST", "/v1/device/conflicts/status", &[Station, Handheld]),
    ("GET", "/v1/device/displacements", &[Station, Handheld]),
    ("GET", "/v1/device/products/{id}/photo", &[Station]),
    ("GET", "/v1/device/pallet-sheets", &[Station]),
    ("POST", "/v1/device/warehouse/lookup", &[Station, Handheld]),
    (
        "POST",
        "/v1/device/warehouse/reprints",
        &[Station, Handheld],
    ),
    // The update offer is open to every paired device kind, as it was before the matrix (plan
    // ОБН-3, spec §10.11.3): a device the host refuses as `app_too_old` must still learn of it.
    ("GET", "/v1/device/update", &[Station, Handheld, Office]),
    (
        "GET",
        "/v1/device/update/installer",
        &[Station, Handheld, Office],
    ),
    ("GET", "/v1/changes", &[Station, Handheld, Office]),
    ("GET", "/v1/changes/stream", &[Station, Handheld, Office]),
];

/// Kinds that may call the office's routes.
pub const OFFICE_KINDS: &[DeviceKind] = &[Station, Office];

/// The kinds allowed on `route` with `method`, or `None` for a route with no rule.
pub fn allowed_kinds(method: &str, route: &str) -> Option<&'static [DeviceKind]> {
    // A HEAD is answered by its route's GET handler (the installer's headers), so it follows
    // the GET row rather than being closed for lack of a row of its own.
    let method = if method == "HEAD" { "GET" } else { method };
    if let Some((_, _, kinds)) = ROUTE_KINDS
        .iter()
        .find(|(m, path, _)| *m == method && *path == route)
    {
        return Some(kinds);
    }
    (route.starts_with("/v1/office/") || route == "/v1/bootstrap").then_some(OFFICE_KINDS)
}

/// `Ok` when `kind` may call `route`; `forbidden` otherwise, with no detail about the table.
pub fn check(method: &str, route: &str, kind: DeviceKind) -> Result<(), ApiError> {
    match allowed_kinds(method, route) {
        Some(kinds) if kinds.contains(&kind) => Ok(()),
        _ => Err(ApiError::forbidden(
            "this kind of device does not call this route",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_route_without_a_rule_is_closed_to_every_kind() {
        for kind in [Station, Office, Handheld] {
            assert!(check("GET", "/v1/device/unheard-of", kind).is_err());
        }
    }

    #[test]
    fn the_office_rule_takes_a_station_and_an_office_pc_only() {
        assert!(check("POST", "/v1/office/login", Station).is_ok());
        assert!(check("GET", "/v1/office/me", Office).is_ok());
        assert!(check("POST", "/v1/office/login", Handheld).is_err());
        assert!(check("POST", "/v1/bootstrap", Handheld).is_err());
    }

    #[test]
    fn a_row_names_the_method_too() {
        assert!(check("GET", "/v1/device/facts", Handheld).is_err());
        assert!(check("POST", "/v1/device/facts", Handheld).is_ok());
    }
}
