//! Built-in 20 mm marking layouts for existing and newly initialized sites.
use serde::Deserialize;
use serde_json::Value;
use sqlx::{Error, SqliteConnection};

use crate::db::next_revision;

#[derive(Deserialize)]
struct Template {
    id: String,
    name: String,
    spec: Value,
}

pub(crate) async fn register(
    conn: &mut SqliteConnection,
    revision: Option<i64>,
) -> Result<(), Error> {
    let initialized: bool =
        sqlx::query_scalar("SELECT initialized_at IS NOT NULL FROM site WHERE id=1")
            .fetch_one(&mut *conn)
            .await?;
    if !initialized {
        return Ok(());
    }
    let templates: Vec<Template> = serde_json::from_str(include_str!(
        "../../proto/fixtures/chz-marking-templates.json"
    ))
    .map_err(|error| Error::Decode(Box::new(error)))?;
    let mut revision = revision;
    for template in templates {
        let matches: Vec<(bool, String)> = sqlx::query_as(
            "SELECT id=?,spec FROM label_templates
             WHERE id=? OR (purpose='product_duplicate' AND name=? AND stock=1)",
        )
        .bind(&template.id)
        .bind(&template.id)
        .bind(&template.name)
        .fetch_all(&mut *conn)
        .await?;
        if matches.iter().any(|(same_id, spec)| {
            *same_id
                || serde_json::from_str::<Value>(spec).is_ok_and(|layout| layout == template.spec)
        }) {
            continue;
        }
        let rev = match revision {
            Some(rev) => rev,
            None => {
                let rev = next_revision(conn).await?;
                revision = Some(rev);
                rev
            }
        };
        sqlx::query(
            "INSERT INTO label_templates (id,name,purpose,enabled,spec,stock,rev) VALUES
             (?,?,'product_duplicate',1,?,1,?)",
        )
        .bind(&template.id)
        .bind(&template.name)
        .bind(template.spec.to_string())
        .bind(rev)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{begin_write, open};

    #[tokio::test]
    async fn a_matching_stock_name_does_not_hide_the_correct_layout() {
        let dir = tempfile::tempdir().unwrap();
        let db = open(&dir.path().join("host.db")).await.unwrap();
        let mut tx = begin_write(&db).await.unwrap();
        sqlx::query("UPDATE site SET initialized_at='2026-12-08T12:00:00Z' WHERE id=1")
            .execute(&mut *tx)
            .await
            .unwrap();
        let templates: Vec<Template> = serde_json::from_str(include_str!(
            "../../proto/fixtures/chz-marking-templates.json"
        ))
        .unwrap();
        for (index, template) in templates.iter().enumerate() {
            let spec = if index == 0 {
                serde_json::json!({"widthMm":58,"heightMm":40})
            } else {
                template.spec.clone()
            };
            sqlx::query(
                "INSERT INTO label_templates (id,name,purpose,enabled,spec,stock,rev) VALUES
                (?,?,'product_duplicate',1,?,1,1)",
            )
            .bind(format!("legacy-{index}"))
            .bind(&template.name)
            .bind(spec.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        register(&mut tx, None).await.unwrap();
        register(&mut tx, None).await.unwrap();
        let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM label_templates ORDER BY id")
            .fetch_all(&mut *tx)
            .await
            .unwrap();
        assert_eq!(ids, [templates[0].id.as_str(), "legacy-0", "legacy-1"]);
    }

    #[tokio::test]
    async fn registers_two_templates_once_after_initialization() {
        let dir = tempfile::tempdir().unwrap();
        let db = open(&dir.path().join("host.db")).await.unwrap();
        let mut tx = begin_write(&db).await.unwrap();
        register(&mut tx, None).await.unwrap();
        let count = |q| sqlx::query_scalar::<_, i64>(q);
        assert_eq!(
            count("SELECT count(*) FROM label_templates")
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
            0
        );
        sqlx::query("UPDATE site SET initialized_at='2026-12-08T12:00:00Z' WHERE id=1")
            .execute(&mut *tx)
            .await
            .unwrap();
        register(&mut tx, None).await.unwrap();
        let revision = count("SELECT rev FROM host_revision")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        register(&mut tx, None).await.unwrap();
        assert_eq!(
            count("SELECT rev FROM host_revision")
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
            revision
        );
        assert_eq!(count("SELECT count(*) FROM label_templates WHERE purpose='product_duplicate' AND stock=1 AND rev>0").fetch_one(&mut *tx).await.unwrap(), 2);
    }
}
