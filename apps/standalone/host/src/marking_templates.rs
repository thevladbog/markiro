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
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM label_templates WHERE id=? OR (purpose='product_duplicate' AND name=? AND stock=1))",
        )
        .bind(&template.id).bind(&template.name).fetch_one(&mut *conn).await?;
        if exists {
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
