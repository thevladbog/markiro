import { WrappingInput } from "../../components/WrappingInput.js";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm, type FieldError } from "react-hook-form";
import { useTranslation } from "react-i18next";

import { Alert, Button, Input, SidePanel } from "@markiro/ui";

import { createTenant, createTenantInputSchema, type CreateTenantInput } from "../tenants/api.js";
import { tenantErrorMessageKey } from "../tenants/errorMessages.js";

function validationMessage(error: FieldError, t: (key: string) => string): string {
  return t(
    `tenants.createForm.validation.${typeof error.message === "string" ? error.message : "required"}`,
  );
}

export function CreateOfflineTenantDialog({
  onCreated,
}: {
  onCreated: (tenantId: string) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const form = useForm<CreateTenantInput>({
    resolver: zodResolver(createTenantInputSchema),
    defaultValues: { tenantName: "", tenantSlug: "", cabinetAccess: "none" },
  });
  const create = useMutation({ mutationFn: createTenant });

  const close = () => {
    form.reset();
    setErrorKey(null);
    setOpen(false);
  };

  const submit = form.handleSubmit(async (values) => {
    setErrorKey(null);
    try {
      const created = await create.mutateAsync(values);
      await queryClient.invalidateQueries({ queryKey: ["platform", "tenants"] });
      form.reset();
      setOpen(false);
      onCreated(created.tenantId);
    } catch (error) {
      setErrorKey(tenantErrorMessageKey("create", error));
    }
  });

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {t("offers.createOfflineTenant.button")}
      </Button>
      <SidePanel
        className="document-editor-panel"
        open={open}
        title={t("offers.createOfflineTenant.title")}
        description={t("offers.createOfflineTenant.hint")}
        size="compact"
        closeLabel={t("offerWorkspace.close")}
        busy={form.formState.isSubmitting}
        onClose={close}
      >
        <form className="tenant-create-form" noValidate onSubmit={(event) => void submit(event)}>
          {errorKey ? <Alert tone="error">{t(errorKey)}</Alert> : null}
          <WrappingInput
            label={t("tenants.createForm.name")}
            required
            {...(form.formState.errors.tenantName
              ? { error: validationMessage(form.formState.errors.tenantName, t) }
              : {})}
            {...form.register("tenantName")}
          />
          <Input
            label={t("tenants.createForm.slug")}
            required
            mono
            autoCapitalize="none"
            autoCorrect="off"
            {...(form.formState.errors.tenantSlug
              ? { error: validationMessage(form.formState.errors.tenantSlug, t) }
              : {})}
            {...form.register("tenantSlug")}
          />
          <div className="tenant-form-actions">
            <Button type="submit" loading={form.formState.isSubmitting}>
              {t("offers.createOfflineTenant.submit")}
            </Button>
            <Button variant="secondary" disabled={form.formState.isSubmitting} onClick={close}>
              {t("tenants.cancel")}
            </Button>
          </div>
        </form>
      </SidePanel>
    </>
  );
}
