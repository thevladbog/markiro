//! Read-only National Catalogue lookup for the office product forms.
//! Do not turn secondary packaging barcodes or ambiguous matches into products.
use std::collections::{BTreeSet, HashMap};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

use super::ChzClient;

// Limit the amount of preview data returned to the webview in one call.
// Each NK request is limited to 25 GTINs. product/info accepts up to 1000.
const MAX_SELECTION: usize = 250;
const REQUEST_SIZE: usize = 25;

pub(crate) fn valid_selection(gtins: &[String]) -> bool {
    (1..=MAX_SELECTION).contains(&gtins.len())
        && gtins
            .iter()
            .all(|s| s.len() == 14 && s.bytes().all(|b| b.is_ascii_digit()))
        && gtins.iter().collect::<BTreeSet<_>>().len() == gtins.len()
}

async fn bounded(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, &'static str> {
    let mut bytes = Vec::new();
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err("chz_invalid_response");
    }
    while let Some(chunk) = response.chunk().await.map_err(|_| "chz_unreachable")? {
        if chunk.len() > limit - bytes.len() {
            return Err("chz_invalid_response");
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

impl ChzClient {
    async fn lookup(
        &self,
        token: &str,
        method: &str,
        gtins: &[String],
    ) -> Result<Vec<Value>, &'static str> {
        let mut req = self
            .http
            .get(format!("{}/api/v3/true-api/nk/{method}", self.origin))
            .bearer_auth(token);
        if !gtins.is_empty() {
            let param = if gtins.len() == 1 { "gtin" } else { "gtins" };
            req = req.query(&[(param, gtins.join(";"))]);
        }
        let response = req.send().await.map_err(|_| "chz_unreachable")?;
        match response.status().as_u16() {
            200 => (),
            401 | 403 | 424 => return Err("authentication_refused"),
            404 => return Ok(Vec::new()),
            429 => return Err("chz_rate_limit"),
            _ => return Err("chz_unreachable"),
        }
        let mut reply: serde_json::Map<String, Value> =
            serde_json::from_slice(&bounded(response, 16 * 1024 * 1024).await?)
                .map_err(|_| "chz_invalid_response")?;
        match reply.remove("result") {
            Some(Value::Array(rows)) => Ok(rows),
            // An empty feed may omit result. Keep the public lookup available,
            // but never turn explicit errors or malformed rows into misses.
            None if !reply.contains_key("error_message") && !reply.contains_key("error_code") => {
                Ok(Vec::new())
            }
            _ => Err("chz_invalid_response"),
        }
    }

    pub(crate) async fn import_cards(
        &self,
        token: &str,
        gtins: &[String],
    ) -> Result<Vec<Value>, &'static str> {
        if !valid_selection(gtins) {
            return Err("invalid_report");
        }
        let mut results = Vec::with_capacity(gtins.len());
        let mut categories = None;
        for batch in gtins.chunks(REQUEST_SIZE) {
            match self.lookup_batch(token, batch, &mut categories).await {
                Ok(rows) => results.extend(rows),
                Err(reason) if results.is_empty() => return Err(reason),
                Err(reason) => {
                    // A later failure must not discard matches already reviewed
                    // by the client, nor generate another request after a 429.
                    for gtin in &gtins[results.len()..] {
                        results.push(json!({"gtin":gtin,"issue":"notLoaded","reason":reason}));
                    }
                    return Ok(results);
                }
            }
        }
        self.complete_products(token, &mut results).await;
        Ok(results)
    }

    // True API §5.6.1 returns the group, TN VED and permits for a specific GTIN, only for
    // goods ready for both marking and turnover. A failure of this optional
    // lookup must not discard the National Catalogue cards already found.
    async fn complete_products(&self, token: &str, results: &mut [Value]) {
        let mut pending = HashMap::new();
        let mut gtins = Vec::new();
        for row in results {
            let Some(card) = row.get("card") else {
                continue;
            };
            if card["canIssue"] == false || card["canIntroduce"] == false {
                continue;
            }
            let Some(gtin) = row["gtin"].as_str() else {
                continue;
            };
            gtins.push(gtin.to_owned());
            pending.insert(gtin.to_owned(), row);
        }
        if gtins.is_empty() {
            return;
        }
        let Ok(response) = self
            .http
            .post(format!("{}/api/v4/true-api/product/info", self.origin))
            .bearer_auth(token)
            .json(&json!({"gtins":gtins,"rdInfo":true}))
            .send()
            .await
        else {
            return;
        };
        if response.status().as_u16() != 200 {
            return;
        }
        let Ok(bytes) = bounded(response, 16 * 1024 * 1024).await else {
            return;
        };
        let Ok(reply) = serde_json::from_slice::<Value>(&bytes) else {
            return;
        };
        let products = items(&reply, "results");
        if products.len() > gtins.len()
            || !reply["errorCode"].is_null()
            || !reply["errorMessage"].is_null()
        {
            return;
        }
        for (gtin, row) in pending {
            let mut matching = products.iter().filter(|p| p["gtin"] == gtin);
            let Some(product) = matching.next() else {
                continue;
            };
            if matching.next().is_some()
                || product["goodMarkFlag"] == false
                || product["goodTurnFlag"] == false
            {
                continue;
            }
            if let Some(id) = product["productGroupId"]
                .as_u64()
                .filter(|id| (1..=u32::MAX as u64).contains(id))
            {
                if !row["card"]["group"].is_null() && row["card"]["group"] != id {
                    continue;
                }
                row["card"]["group"] = json!(id);
            } else if !product["productGroupId"].is_null() {
                continue;
            }
            if let Some(code) = product["tnVedCode10"]
                .as_str()
                .filter(|v| v.len() == 10 && v.bytes().all(|b| b.is_ascii_digit()))
            {
                row["card"]["tnved"] = json!(code);
            }
            // An empty list explicitly prevents falling back to an inactive permit in good_attrs.
            if !product["certDocList"].is_null() {
                let permits: Vec<_> = items(product, "certDocList")
                    .iter()
                    .filter_map(|doc| {
                        if doc["active"] != true
                            || (!doc["dateTo"].is_null() && !doc["dateTo"].is_string())
                        {
                            return None;
                        }
                        Some(
                            json!({"kind":doc["type"].as_str()?,"number":doc["number"].as_str()?,
                       "date":doc["date"].as_str()?,"dateTo":doc["dateTo"].as_str()}),
                        )
                    })
                    .collect();
                row["card"]["permits"] = Value::Array(permits);
            }
        }
    }

    async fn lookup_batch(
        &self,
        token: &str,
        gtins: &[String],
        categories: &mut Option<GroupIndex>,
    ) -> Result<Vec<Value>, &'static str> {
        let own = self.lookup(token, "feed-product", gtins).await?;
        let missing: Vec<_> = gtins
            .iter()
            .filter(|gtin| matches!(find(&own, gtin), Match::Missing))
            .cloned()
            .collect();
        let public = if missing.is_empty() {
            Vec::new()
        } else {
            self.lookup(token, "product", &missing).await?
        };
        // Share the tree only for this authorized selection. An unavailable
        // category must never result in a guess based on a product's name.
        if categories.is_none()
            && own
                .iter()
                .chain(&public)
                .any(|row| !items(row, "categories").is_empty())
        {
            *categories = Some(match self.lookup(token, "categories", &[]).await {
                Ok(rows) => group_index(&rows),
                Err(error @ ("chz_rate_limit" | "authentication_refused")) => return Err(error),
                Err(_) => GroupIndex::new(),
            });
        }
        let empty = GroupIndex::new();
        let groups = categories.as_ref().unwrap_or(&empty);
        Ok(gtins
            .iter()
            .map(|gtin| {
                let matched = match find(&own, gtin) {
                    Match::Missing => find(&public, gtin),
                    other => other,
                };
                match matched {
                    Match::Missing => json!({"gtin":gtin,"issue":"missing"}),
                    Match::Ambiguous => json!({"gtin":gtin,"issue":"ambiguous"}),
                    Match::Packaging => json!({"gtin":gtin,"issue":"packaging"}),
                    Match::Found(row) => json!({"gtin":gtin,"card":project(row,gtin,groups)}),
                }
            })
            .collect())
    }
}

fn items<'a>(row: &'a Value, key: &str) -> &'a [Value] {
    row[key].as_array().map(Vec::as_slice).unwrap_or_default()
}

enum Match<'a> {
    Missing,
    Ambiguous,
    Packaging,
    Found(&'a Value),
}

fn same_gtin(value: &Value, gtin: &str) -> bool {
    value.as_str().is_some_and(|s| {
        matches!(s.len(), 8 | 12 | 13 | 14)
            && s.bytes().all(|b| b.is_ascii_digit())
            && format!("{s:0>14}") == gtin
    })
}

fn find<'a>(rows: &'a [Value], gtin: &str) -> Match<'a> {
    let mut matched = Match::Missing;
    for row in rows {
        for id in items(row, "identified_by") {
            if id["type"] != "gtin" || !same_gtin(&id["value"], gtin) {
                continue;
            }
            if !matches!(matched, Match::Missing) {
                return Match::Ambiguous;
            }
            if (!id["level"].is_null() && id["level"] != "trade-unit")
                || (!id["multiplier"].is_null() && id["multiplier"] != 1)
            {
                matched = Match::Packaging;
            } else {
                matched = Match::Found(row);
            }
        }
    }
    matched
}

type GroupIndex = HashMap<u64, BTreeSet<u64>>;

fn group_index(rows: &[Value]) -> GroupIndex {
    let mut groups = GroupIndex::new();
    for row in rows {
        let Some(id) = row["cat_id"].as_u64() else {
            continue;
        };
        // §10.7 makes the activity flag optional. An explicitly inactive
        // or malformed category cannot supply a marking group.
        let codes = if row
            .get("category_active")
            .is_none_or(|active| active == true)
        {
            items(row, "gismt_codes")
                .iter()
                .map(Value::as_u64)
                .collect::<Option<BTreeSet<_>>>()
                .unwrap_or_default()
        } else {
            BTreeSet::new()
        };
        groups.entry(id).and_modify(|g| g.clear()).or_insert(codes);
    }
    groups
}

fn group(row: &Value, groups: &GroupIndex) -> Option<u64> {
    let mut categories = items(row, "categories")
        .iter()
        .map(|c| groups.get(&c["cat_id"].as_u64()?));
    let mut common = categories.next()??.clone();
    for category in categories {
        let codes = category?;
        common.retain(|id| codes.contains(id));
    }
    if common.len() == 1 {
        common.pop_first().filter(|n| *n > 0)
    } else {
        None
    }
}

fn project(row: &Value, gtin: &str, groups: &GroupIndex) -> Value {
    let categories: Vec<_> = items(row, "categories")
        .iter()
        .filter_map(|c| c["cat_name"].as_str())
        .collect();
    let attributes: Vec<_> = items(row, "good_attrs")
        .iter()
        .filter_map(|attr| {
            if !attr["gtin"].is_null() && !same_gtin(&attr["gtin"], gtin) {
                return None;
            }
            let name = attr["attr_name"].as_str()?;
            let value = match &attr["attr_value"] {
                Value::String(s) => s.clone(),
                Value::Number(_) | Value::Bool(_) => attr["attr_value"].to_string(),
                _ => return None,
            };
            Some(json!({"name":name,"value":value,"id":attr["attr_id"].as_u64(),"unit":attr["attr_value_type"].as_str()}))
        })
        .take(100)
        .collect();
    let detailed: Vec<_> = items(row, "good_detailed_status")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let composition: Vec<_> = items(row, "set_gtins")
        .iter()
        .map(|part| {
            json!({
                "gtin":part["gtin"].as_str().unwrap_or_default(),
                "quantity":part["quantity"].as_u64().unwrap_or_default()
            })
        })
        .collect();
    let photo = items(row, "good_images")
        .iter()
        .filter(|img| {
            img["barcode"].is_null() || img["barcode"] == "" || same_gtin(&img["barcode"], gtin)
        })
        .filter_map(|img| {
            Some((
                img["photo_type"] != "default",
                photo_url(img["photo_url"].as_str()?)?,
            ))
        })
        .min_by_key(|(secondary, _)| *secondary)
        .map(|(_, url)| url)
        .or_else(|| row["good_img"].as_str().and_then(photo_url));
    json!({
        "name":row["good_name"].as_str(),
        "status":row["good_status"].as_str().unwrap_or("unknown"),
        "detailedStatuses":detailed,
        "canIssue":row["good_mark_flag"].as_bool(),
        "canIntroduce":row["good_turn_flag"].as_bool(),
        "group":group(row,groups),"categories":categories,
        "brand":row["brand_name"].as_str(),"producer":row["producer_name"].as_str(),
        "inn":row["producer_inn"].as_str(),"attributes":attributes,
        "attributesTruncated":items(row,"good_attrs").len()>100,
        "photo":photo.map(|url|url.to_string()),
        "isSet":row["is_set"]==true || !composition.is_empty(), "isKit":row["is_kit"]==true,
        "composition":composition
    })
}

// Never forward the bearer token to a photo endpoint. Only documented
// catalogue media paths are allowed, even on a direct IPC call.
fn photo_path<'a>(source: &'a reqwest::Url, catalog: &reqwest::Url) -> Option<&'a str> {
    let path = source.path();
    if source.scheme() != "https"
        || source.origin() != catalog.origin()
        || !source.username().is_empty()
        || source.password().is_some()
        || source.query().is_some()
        || source.fragment().is_some()
        || !(path.starts_with("/s3/") || path.starts_with("/i/"))
        || path.ends_with('/')
    {
        return None;
    }
    Some(path)
}

fn photo_url(raw: &str) -> Option<reqwest::Url> {
    let source = reqwest::Url::parse(raw).ok()?;
    let mut catalog = reqwest::Url::parse("https://национальный-каталог.рф").ok()?;
    let path = photo_path(&source, &catalog)?;
    catalog.set_path(path);
    Some(catalog)
}

fn photo_client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .https_only(true)
        .timeout(super::TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
}

pub(crate) async fn photo(raw: &str) -> Result<Value, &'static str> {
    let url = photo_url(raw).ok_or("chz_invalid_response")?;
    let client = photo_client().map_err(|_| "chz_unreachable")?;
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| "chz_unreachable")?;
    if response.status() != 200 {
        return Err("chz_unreachable");
    }
    let bytes = bounded(response, 5 * 1024 * 1024).await?;
    let mime = if bytes.starts_with(&[255, 216, 255]) {
        "image/jpeg"
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        return Err("chz_invalid_response");
    };
    Ok(json!({"mediaType":mime,"dataBase64":STANDARD.encode(bytes)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn catalog_import_resolves_missing_groups_by_exact_gtin_once_for_the_selection() {
        use wiremock::{
            matchers::{body_json, header, method, path},
            Mock, MockServer, ResponseTemplate,
        };
        let server = MockServer::start().await;
        let gtins: Vec<_> = (1..=7).map(|i| format!("{i:014}")).collect();
        let rows: Vec<_> = gtins
            .iter()
            .enumerate()
            .map(|(i, gtin)| {
                json!({
                    "identified_by":[{"type":"gtin", "value":gtin}],
                    "good_name":"Из каталога", "good_status":"published",
                    "good_mark_flag":true,"good_turn_flag":i!=5,
                    "categories":[{"cat_id":i+1}]
                })
            })
            .collect();
        Mock::given(path("/api/v3/true-api/nk/feed-product"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"result":rows})))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(path("/api/v3/true-api/nk/categories"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"result":[
                {"cat_id":1,"category_active":true,"gismt_codes":[8,15]},
                {"cat_id":2,"gismt_codes":[13]},
                {"cat_id":3,"category_active":true,"gismt_codes":[8]},
                {"cat_id":4,"category_active":false,"gismt_codes":[35]}
            ]})))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v4/true-api/product/info"))
            .and(header("Authorization", "Bearer synthetic"))
            .and(body_json(
                json!({"gtins":[gtins[0],gtins[1],gtins[2],gtins[3],gtins[4],gtins[6]],"rdInfo":true}),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"results":[
                {"gtin":gtins[4],"productGroupId":13},
                {"gtin":gtins[0],"productGroupId":15,"name":"Другое название"},
                {"gtin":gtins[4],"productGroupId":8},
                {"gtin":"00000000000099","productGroupId":35},
                {"gtin":gtins[1],"productGroupId":15,"tnVedCode10":"2203000000"},
                {"gtin":gtins[2],"productGroupId":8,"tnVedCode10":"0401201100","certDocList":[
                    {"type":"CONFORMITY_DECLARATION","number":"D-17","date":"2024-02-29","dateTo":"2034-01-01","active":true,"other":"not for the office"},
                    {"type":"CONFORMITY_CERTIFICATE","number":"C-10","date":"2024-02-29","active":false}
                ]}
            ]})))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let rows = client.import_cards("synthetic", &gtins).await.unwrap();
        assert_eq!(rows[0]["card"]["group"], 15);
        assert_eq!(rows[0]["card"]["name"], "Из каталога");
        assert_eq!(rows[1]["card"]["group"], 13);
        assert_eq!(rows[2]["card"]["group"], 8);
        assert!(rows[1]["card"].get("tnved").is_none());
        assert_eq!(rows[2]["card"]["tnved"], "0401201100");
        assert_eq!(
            rows[2]["card"]["permits"],
            json!([{"kind":"CONFORMITY_DECLARATION","number":"D-17","date":"2024-02-29","dateTo":"2034-01-01"}])
        );
        for row in &rows[3..] {
            assert!(row["card"]["group"].is_null());
        }
    }

    #[tokio::test]
    async fn catalog_import_keeps_the_card_if_group_lookup_is_unavailable() {
        use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};
        let server = MockServer::start().await;
        let gtin = "04600682000013";
        Mock::given(path("/api/v3/true-api/nk/feed-product"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"result":[{
                "identified_by":[{"type":"gtin","value":gtin}], "good_name":"Кефир"
            }]})))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(path("/api/v4/true-api/product/info"))
            .respond_with(ResponseTemplate::new(429))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        let rows = client
            .import_cards("synthetic", &[gtin.to_owned()])
            .await
            .unwrap();
        assert_eq!(rows[0]["card"]["name"], "Кефир");
        assert!(rows[0]["card"]["group"].is_null());
    }

    #[tokio::test]
    async fn catalog_import_splits_one_authorized_selection_and_keeps_completed_batches() {
        use wiremock::{
            matchers::{header, path, query_param},
            Mock, MockServer, ResponseTemplate,
        };
        let server = MockServer::start().await;
        let gtins: Vec<_> = (0..26).map(|i| format!("{i:014}")).collect();
        let rows: Vec<_> = gtins[..25]
            .iter()
            .map(|gtin| {
                json!({
                  "identified_by":[{"type":"gtin","value":gtin}],
                  "good_name":"Товар","good_status":"published"
                })
            })
            .collect();
        Mock::given(path("/api/v3/true-api/nk/feed-product"))
            .and(header("Authorization", "Bearer synthetic"))
            .and(query_param("gtins", gtins[..25].join(";")))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"result":rows})))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(path("/api/v3/true-api/nk/feed-product"))
            .and(header("Authorization", "Bearer synthetic"))
            .and(query_param("gtin", gtins[25].clone()))
            .respond_with(ResponseTemplate::new(429))
            .expect(1)
            .mount(&server)
            .await;
        let client = ChzClient::at_origin(&server.uri()).unwrap();
        Mock::given(path("/api/v4/true-api/product/info"))
            .respond_with(ResponseTemplate::new(200))
            .expect(0)
            .mount(&server)
            .await;
        let result = client.import_cards("synthetic", &gtins).await.unwrap();
        assert_eq!(result.len(), 26);
        assert!(result[..25]
            .iter()
            .all(|row| row["card"]["name"] == "Товар"));
        assert_eq!(
            result[25],
            json!({"gtin":gtins[25],"issue":"notLoaded","reason":"chz_rate_limit"})
        );
    }

    #[tokio::test]
    async fn catalog_import_falls_back_only_for_empty_feed_and_refuses_malformed_result() {
        use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};
        let gtin = "04600682000013".to_owned();
        for body in [
            json!({}),
            json!({"result":null}),
            json!({"result":{}}),
            json!({"error_message":"bad request"}),
            json!([]),
        ] {
            let server = MockServer::start().await;
            let empty = body == json!({});
            Mock::given(path("/api/v3/true-api/nk/feed-product"))
                .respond_with(ResponseTemplate::new(200).set_body_json(body))
                .expect(1)
                .mount(&server)
                .await;
            Mock::given(path("/api/v3/true-api/nk/product"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "result":[{"identified_by":[{"type":"gtin","value":gtin}],"good_name":"Кефир"}]
                })))
                .expect(if empty { 1u64 } else { 0u64 })
                .mount(&server)
                .await;
            let client = ChzClient::at_origin(&server.uri()).unwrap();
            let result = client
                .import_cards("synthetic", std::slice::from_ref(&gtin))
                .await;
            if empty {
                assert_eq!(result.unwrap()[0]["card"]["name"], "Кефир");
            } else {
                assert_eq!(result, Err("chz_invalid_response"));
            }
        }
    }

    #[test]
    fn catalog_import_refuses_ambiguous_packaging_and_mismatched_results() {
        let gtin = "04600682000013";
        let row = json!({"identified_by":[{"type":"gtin","value":gtin}]});
        assert!(matches!(
            find(&[row.clone(), row.clone()], gtin),
            Match::Ambiguous
        ));
        let mut boxed = row.clone();
        boxed["identified_by"][0]["level"] = json!("box");
        assert!(matches!(find(&[boxed], gtin), Match::Packaging));
        assert!(matches!(find(&[row], "04607001234562"), Match::Missing));
        assert!(!valid_selection(&[gtin.to_owned(), gtin.to_owned()]));
        assert!(!valid_selection(
            &(0..=MAX_SELECTION)
                .map(|i| format!("{i:014}"))
                .collect::<Vec<_>>()
        ));
    }

    #[test]
    fn catalog_photo_requires_a_file_and_never_uses_url_credentials_or_parameters() {
        for suffix in [
            "/s3/",
            "/i/med/",
            "/i/a.jpg?key=example",
            "/s3/a.jpg#section",
        ] {
            assert!(photo_url(&format!("https://национальный-каталог.рф{suffix}")).is_none());
        }
        assert!(photo_url("https://user@национальный-каталог.рф/i/a.jpg").is_none());
        assert!(photo_url("https://национальный-каталог.рф//other.example/i/a.jpg").is_none());
    }

    #[tokio::test]
    async fn catalog_photo_transport_refuses_cleartext_before_sending() {
        let server = wiremock::MockServer::start().await;
        let result = photo_client().unwrap().get(server.uri()).send().await;
        assert!(server.received_requests().await.unwrap().is_empty());
        assert!(result.unwrap_err().is_builder());
    }

    #[test]
    fn catalog_import_retains_units_and_document_ids_only_for_matching_gtin() {
        let row = json!({"good_attrs":[
            {"attr_name":"Документ","attr_id":23557,"attr_value":"D-17:::2024-02-29","gtin":"4607001234562"},
            {"attr_name":"Срок годности","attr_value":10,"attr_value_type":"сут"},
            {"attr_name":"Срок годности","attr_value":8,"gtin":"04600682000013"}
        ]});
        let data = project(&row, "04607001234562", &GroupIndex::new());
        assert_eq!(data["attributes"][0]["id"], 23557);
        assert_eq!(data["attributes"][1]["unit"], "сут");
        assert_eq!(data["attributes"].as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn catalog_import_restricts_media_to_catalog_origins_and_paths() {
        assert!(photo_url("http://национальный-каталог.рф/i/a.jpg").is_none());
        let encoded = "https://национальный-каталог.рф/i/med/product%201.jpg";
        assert_eq!(
            photo_url(encoded).unwrap().as_str(),
            reqwest::Url::parse(encoded).unwrap().as_str()
        );
        for unsafe_url in [
            "https://example.org/i/med/photo.jpg",
            "https://национальный-каталог.рф:8443/i/a.jpg",
            "https://национальный-каталог.рф/i/a.jpg?version=1",
            "https://национальный-каталог.рф/other",
            "https://национальный-каталог.рф@127.0.0.1/s3/med/a.jpg",
        ] {
            assert_eq!(photo(unsafe_url).await, Err("chz_invalid_response"));
        }
        let url = "https://национальный-каталог.рф/s3/med/1.jpg";
        let row = json!({"good_images":[{"photo_url":url,"photo_type":"default"}],
            "set_gtins":[{"gtin":"4600682000013","quantity":2}],"is_set":true});
        let data = project(&row, "04607001234562", &GroupIndex::new());
        assert_eq!(data["photo"], photo_url(url).unwrap().to_string());
        assert_eq!(data["composition"][0]["quantity"], 2);
    }
}
