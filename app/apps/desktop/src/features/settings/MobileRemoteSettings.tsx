import { IPC, isMobileRelayUrl, narrowerPermissionMode, type MobilePairingCode, type RacpPermissionMode } from "@pi-desktop/shared";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Select } from "../../components/ui";
import { invoke } from "../../lib/api";
import { SettingsCard } from "./primitives";
import { useMobileRemote } from "./use-mobile-remote";
import "./mobile-remote.css";

const modes = {
  ask: "settings.permissionModeAsk",
  "accept-edits": "settings.permissionModeAcceptEdits",
  auto: "settings.permissionModeAuto",
} as const;
const roles = { owner: "mobileRemote.owner", controller: "mobileRemote.controller", approver: "mobileRemote.approver", viewer: "mobileRemote.viewer" };

export function MobileRemoteSettings() {
  const { t, i18n } = useTranslation();
  const { state, code, busy, failed, change } = useMobileRemote();
  const [draft, setDraft] = useState<string>();
  const [enabling, setEnabling] = useState(false);
  const [consent, setConsent] = useState<string>();
  const [raise, setRaise] = useState<RacpPermissionMode>();
  const [revoking, setRevoking] = useState<string>();
  const url = draft ?? state?.relayUrl ?? "";
  const valid = isMobileRelayUrl(url);
  const channels = IPC.invoke;
  const date = (timestamp?: string) => timestamp ? new Date(timestamp).toLocaleString(i18n.language) : t("mobileRemote.never");
  function setCeiling(mode: RacpPermissionMode) {
    setRaise(undefined);
    void change(() => invoke<void>(channels.mobileRemoteCeiling, mode));
  }
  return <div className="mobile-remote-settings">
    {failed && <p role="alert">{t("mobileRemote.failed")}</p>}
    {!state ? <p role="status">{t("common.loading")}</p> : <>
      <SettingsCard title={t("mobileRemote.access")}>
        <div className="mobile-remote-body">
          <label>{t("mobileRemote.relay")}
            <Input value={state.enabled ? state.relayUrl : url} disabled={busy || state.enabled || !!consent}
              placeholder={t("mobileRemote.urlExample")} aria-invalid={!!url && !valid}
              onChange={event => setDraft(event.target.value)} />
          </label>
          {!state.enabled && url && !valid && <p>{t("mobileRemote.invalidUrl")}</p>}
          {(enabling || state.enabled) && <p role="status">{t(state.online ? "mobileRemote.online" : "mobileRemote.connecting")}</p>}
          {consent && !state.enabled ? <div className="mobile-remote-confirm">
            <strong>{t("mobileRemote.consent", { origin: new URL(consent).origin })}</strong>
            <p>{t("mobileRemote.privacy")}</p>
            <p>{t("mobileRemote.scope")}</p>
            <div className="mobile-remote-actions">
              <Button disabled={busy} onClick={() => {
                setConsent(undefined);
                setEnabling(true);
                void change(() => invoke<MobilePairingCode>(channels.mobileRemoteEnable, consent, true)).finally(() => setEnabling(false));
              }}>{t("mobileRemote.agree")}</Button>
              <Button disabled={busy} onClick={() => setConsent(undefined)}>{t("common.cancel")}</Button>
            </div>
          </div> : <div className="mobile-remote-actions">
            <Button disabled={busy || (state.enabled ? !state.online : !valid)} onClick={() => {
              if (!state.enabled) setConsent(url);
              else void change(() => invoke<MobilePairingCode>(channels.mobileRemoteOffer));
            }}>{t(code ? "mobileRemote.regenerate" : "mobileRemote.pair")}</Button>
            {(enabling || state.enabled) && <Button disabled={busy && !enabling} onClick={() => {
              setEnabling(false);
              void change(() => invoke<void>(channels.mobileRemoteDisable), true);
            }}>
              {t("mobileRemote.disable")}
            </Button>}
          </div>}
          {code && state.enabled && state.online && <div className="mobile-remote-offer">
            <QRCodeSVG value={code.link} size={256} level="M" marginSize={4} role="img" aria-label={t("mobileRemote.qr")} />
            <div><p>{t("mobileRemote.expires", { time: date(code.expiresAt) })}</p>
              <p>{code.origin}</p><strong>{t("mobileRemote.fingerprint")}</strong><code>{code.fingerprint}</code></div>
          </div>}
        </div>
      </SettingsCard>
      <SettingsCard title={t("mobileRemote.ceiling")}>
        <div className="mobile-remote-body">
          <Select aria-label={t("mobileRemote.ceiling")} disabled={busy} value={raise ?? state.remoteMaxPermissionMode}
            onChange={event => {
              const next = event.target.value as RacpPermissionMode;
              if (next !== state.remoteMaxPermissionMode && narrowerPermissionMode(next, state.remoteMaxPermissionMode) !== next) setRaise(next);
              else setCeiling(next);
            }}>
            {Object.entries(modes).map(([mode, key]) => <option key={mode} value={mode}>{t(key)}</option>)}
          </Select>
          {raise && <div className="mobile-remote-confirm">
            <p>{t(raise === "auto" ? "mobileRemote.autoWarning" : "mobileRemote.editsWarning")}</p>
            <div className="mobile-remote-actions">
              <Button disabled={busy} onClick={() => setCeiling(raise)}>{t("mobileRemote.raise")}</Button>
              <Button disabled={busy} onClick={() => setRaise(undefined)}>{t("common.cancel")}</Button>
            </div>
          </div>}
        </div>
      </SettingsCard>
      <SettingsCard title={t("mobileRemote.devices")}>
        <div className="mobile-remote-body">
          {!state.devices.length && <p>{t("mobileRemote.empty")}</p>}
          {state.devices.map(device => {
            const key = device.enrollment + "/" + device.deviceId;
            return <article key={key} className="mobile-remote-device">
              <strong>{device.label}</strong><code>{device.deviceId}</code>
              <dl>
                <dt>{t("mobileRemote.role")}</dt><dd>{device.roles.map(role => t(roles[role])).join(", ")}</dd>
                <dt>{t("mobileRemote.origin")}</dt><dd>{device.origin}</dd>
                <dt>{t("mobileRemote.created")}</dt><dd>{date(device.createdAt)}</dd>
                <dt>{t("mobileRemote.seen")}</dt><dd>{date(device.lastSeenAt)}</dd>
                <dt>{t("mobileRemote.revoked")}</dt><dd>{date(device.revokedAt)}</dd>
              </dl>
              {!device.revokedAt && (revoking === key ? <div className="mobile-remote-confirm">
                <p>{t("mobileRemote.revokeWarning", { name: device.label })}</p>
                <div className="mobile-remote-actions">
                  <Button disabled={busy} onClick={() => {
                    setRevoking(undefined);
                    void change(() => invoke<void>(channels.mobileRemoteRevoke, device.enrollment, device.deviceId));
                  }}>{t("mobileRemote.confirmRevoke")}</Button>
                  <Button disabled={busy} onClick={() => setRevoking(undefined)}>{t("common.cancel")}</Button>
                </div>
              </div> : <Button disabled={busy} onClick={() => setRevoking(key)}>{t("mobileRemote.revoke")}</Button>)}
            </article>;
          })}
        </div>
      </SettingsCard>
    </>}
  </div>;
}
