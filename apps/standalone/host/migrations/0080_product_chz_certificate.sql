-- Optional office-only defaults. NULL preserves every existing product.
ALTER TABLE products ADD COLUMN chz_certificate TEXT
    CHECK (chz_certificate IS NULL OR json_valid(chz_certificate));
