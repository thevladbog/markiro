//! СУЗ 3.0.42, §4.4.1.1 and table 9, §§5.3.1.4, 5.3.1.10, 5.3.1.12.
//! Only UNIT orders for production/import without a service provider.
//! Tobacco needs factory fields and a different code structure. Pharma has
//! a separate authorization and no productionOrderId for reconciliation.

use Verification::{Ai91And92, Ai93};

#[derive(Clone, Copy)]
pub enum Verification {
    Ai93,
    Ai91And92(usize),
}

pub struct UnitFormat {
    pub id: u32,
    /// SELF_MADE length, excluding the country prefix added by OMS.
    pub serial_length: usize,
    pub verification: Verification,
}

pub struct UnitRules {
    pub group: &'static str,
    pub formats: &'static [UnitFormat],
    pub payment_selectable: bool,
    pub application_days: Option<i64>,
}

impl UnitRules {
    pub fn format(&self, id: u32) -> Option<&UnitFormat> {
        self.formats.iter().find(|f| f.id == id)
    }

    pub fn allows_payment(&self, payment: Option<u32>) -> bool {
        matches!(
            (self.payment_selectable, payment),
            (true, Some(1 | 2)) | (false, None)
        )
    }
}

const fn short(id: u32, serial_length: usize) -> UnitFormat {
    UnitFormat {
        id,
        serial_length,
        verification: Ai93,
    }
}

const fn full(id: u32, serial_length: usize) -> UnitFormat {
    UnitFormat {
        id,
        serial_length,
        verification: Ai91And92(44),
    }
}

const fn selectable(group: &'static str, days: i64, formats: &'static [UnitFormat]) -> UnitRules {
    UnitRules {
        group,
        formats,
        payment_selectable: true,
        application_days: Some(days),
    }
}

// No paymentType attribute on the outbound request. Absence of a published
// deadline is not a guarantee of perpetual validity.
const fn automatic(
    group: &'static str,
    application_days: Option<i64>,
    formats: &'static [UnitFormat],
) -> UnitRules {
    UnitRules {
        group,
        formats,
        payment_selectable: false,
        application_days,
    }
}

const SHOE: UnitFormat = UnitFormat {
    id: 1,
    serial_length: 12,
    verification: Ai91And92(88),
};

const RULES: &[UnitRules] = &[
    automatic("lp", Some(90), &[full(10, 12)]),
    automatic("shoes", Some(90), &[SHOE]),
    automatic("perfumery", Some(90), &[full(9, 12)]),
    automatic("tires", Some(90), &[full(7, 12)]),
    automatic("electronics", Some(90), &[full(8, 19)]),
    selectable("milk", 30, &[short(20, 5)]),
    selectable("bicycle", 30, &[full(11, 12)]),
    selectable("wheelchairs", 30, &[full(12, 12)]),
    selectable("water", 30, &[short(16, 12)]),
    selectable("beer", 60, &[short(18, 6)]),
    selectable("bio", 30, &[short(23, 12), full(30, 12)]),
    selectable("antiseptic", 30, &[short(25, 12), full(31, 12)]),
    selectable("petfood", 30, &[full(26, 5), short(41, 5)]),
    selectable("seafood", 30, &[full(27, 5), short(38, 5)]),
    selectable("nabeer", 60, &[short(28, 6)]),
    selectable("softdrinks", 30, &[short(29, 12)]),
    selectable("meat", 30, &[short(32, 5), full(74, 12)]),
    selectable("vetpharma", 30, &[full(50, 12)]),
    selectable("toys", 30, &[full(34, 12), short(59, 5)]),
    selectable("radio", 30, &[full(36, 19), short(37, 19)]),
    automatic("titan", None, &[short(39, 12)]),
    selectable("conserve", 30, &[full(48, 5), short(49, 5)]),
    selectable("vegetableoil", 30, &[short(40, 12), full(51, 12)]),
    automatic("opticfiber", None, &[full(44, 12), short(45, 12)]),
    selectable("chemistry", 60, &[full(46, 5), short(47, 5)]),
    automatic("books", None, &[full(52, 12)]),
    selectable("grocery", 30, &[full(42, 12), short(43, 12)]),
    selectable("construction", 30, &[short(53, 12), full(54, 12)]),
    automatic("fire", None, &[short(55, 5), full(56, 12)]),
    automatic("heater", None, &[short(57, 5), full(58, 5)]),
    automatic("cableraw", None, &[short(62, 12), full(63, 12)]),
    selectable("autofluids", 30, &[short(60, 12), full(61, 12)]),
    automatic("polymer", None, &[short(64, 5), full(65, 5)]),
    selectable("sweets", 30, &[short(66, 5), full(67, 12)]),
    automatic("carparts", None, &[short(68, 5), full(69, 12)]),
    selectable("furslp", 30, &[full(85, 12)]),
    selectable("nicotindev", 30, &[short(70, 12), full(71, 12)]),
    selectable("gadgets", 30, &[short(72, 19), full(73, 19)]),
    automatic("frozen", None, &[short(83, 5), full(84, 12)]),
    selectable("fertilizers", 30, &[short(81, 12), full(82, 12)]),
    automatic("homeware", None, &[short(77, 5), full(78, 12)]),
    automatic("vetbio", None, &[short(75, 5), full(76, 12)]),
    automatic("industrial", None, &[full(80, 12)]),
    automatic("pyrotechnics", None, &[short(86, 5), full(87, 12)]),
];

pub fn unit_rules(group: &str) -> Option<&'static UnitRules> {
    RULES.iter().find(|rules| rules.group == group)
}
