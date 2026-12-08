use markiro_proto::chz_orders::Order;

pub(super) fn order_payload(order: &Order) -> Result<Vec<u8>, &'static str> {
    // Use the reservation UUID to match a later manual recovery.
    let mut product = serde_json::json!({
        "gtin": order.gtin,
        "quantity": order.quantity,
        "templateId": order.template_id,
        "cisType": "UNIT",
        "serialNumberType": if order.serial_numbers.is_empty() { "OPERATOR" } else { "SELF_MADE" },
    });
    if !order.serial_numbers.is_empty() {
        product["serialNumbers"] = serde_json::json!(order.serial_numbers);
    }

    serde_json::to_vec(&serde_json::json!({
        "productGroup": order.product_group,
        "products": [product],
        "attributes": {
            "releaseMethodType": order.release_method,
            "paymentType": order.payment_type,
            "productionOrderId": order.id,
        }
    }))
    .map_err(|_| "invalid_request")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn signs_only_the_suz_fields_and_preserves_a_recovery_correlation_id() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../../../proto/fixtures/chz-orders.json")).unwrap();
        let mut order: Order = serde_json::from_value(fixtures["order"].clone()).unwrap();
        let supplied_serials = std::mem::take(&mut order.serial_numbers);
        let payload = |order: &Order| -> serde_json::Value {
            serde_json::from_slice(&order_payload(order).unwrap()).unwrap()
        };
        let generated = payload(&order);
        assert_eq!(
            generated,
            json!({
                "productGroup": "milk",
                "products": [{
                    "gtin": "04600682000013", "quantity": 2, "templateId": 20,
                    "cisType": "UNIT", "serialNumberType": "OPERATOR"
                }],
                "attributes": {
                    "releaseMethodType": "PRODUCTION", "paymentType": 2,
                    "productionOrderId": "12345678-1000-4000-8000-1234567890cd"
                }
            })
        );
        order.serial_numbers = supplied_serials;
        let supplied = payload(&order);
        assert_eq!(supplied["products"][0]["serialNumberType"], "SELF_MADE");
        assert_eq!(
            supplied["products"][0]["serialNumbers"],
            json!(["ABC12", "ABC34"])
        );
    }
}
