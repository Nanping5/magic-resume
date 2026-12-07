import {
  ArrowDown,
  Check,
  Cloud,
  FileText,
  Layers,
  LockKeyhole,
  Pencil,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  X,
  Zap,
} from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";

export type DemoKind =
  | "assistant-optimize"
  | "assistant-jd"
  | "assistant-custom"
  | "assistant-review"
  | "local"
  | "export";

function FlowConnector({ className = "" }: { className?: string }) {
  return (
    <div className={`demo-connector ${className}`}>
      <span className="demo-flow-line" />
      <span className="demo-flow-arrow">
        <ArrowDown size={15} strokeWidth={1.6} />
      </span>
    </div>
  );
}

export default function FeatureDemo({ kind }: { kind: DemoKind }) {
  const t = useTranslations("home.redesign.illustrations");

  return (
    <div className={`feature-demo feature-demo-${kind}`} aria-hidden="true">
      <span className="feature-demo-grid" />
      <span className="feature-demo-glow" />
      <div className="feature-demo-content" key={kind}>
        {kind === "assistant-optimize" && (
          <>
            <div className="demo-draft">
              <span className="demo-eyebrow">{t("draft")}</span>
              <p>{t("before")}</p>
            </div>
            <FlowConnector />
            <div className="demo-paper demo-polished">
              <div className="demo-paper-heading">
                <span>
                  <Zap size={15} />
                  {t("aiOptimizeHeading")}
                </span>
                <span className="demo-pill-tag">ResumeSkills</span>
              </div>
              <p>
                {t("aiOptimizeAfterStart")}
                <span className="demo-metric-token">{t("aiOptimizeMetric")}</span>
                {t("aiOptimizeAfterEnd")}
              </p>
              <div className="demo-paper-footer">
                <span>{t("aiSkillBullet")}</span>
                <span>{t("aiSkillQuantify")}</span>
                <span>{t("aiNoFabricate")}</span>
              </div>
            </div>
          </>
        )}

        {kind === "assistant-jd" && (
          <div className="demo-paper demo-jd-card">
            <div className="demo-paper-heading">
              <span>
                <Target size={15} />
                {t("aiJdHeading")}
              </span>
              <span className="demo-score-badge">{t("aiJdScore")}</span>
            </div>
            <div className="demo-jd-section">
              <span className="demo-eyebrow">{t("aiJdMissingLabel")}</span>
              <div className="demo-keyword-row">
                {["Kubernetes", "gRPC", "Prometheus", "RAG"].map((kw, index) => (
                  <span
                    className="demo-keyword-chip"
                    style={{ animationDelay: `${index * 90 + 140}ms` }}
                    key={kw}
                  >
                    + {kw}
                  </span>
                ))}
              </div>
            </div>
            <div className="demo-jd-suggestion">
              <span className="demo-eyebrow">{t("aiJdAlignedLabel")}</span>
              <p>{t("aiJdAlignedText")}</p>
            </div>
            <div className="demo-paper-footer">
              <span>resume-tailor</span>
              <span>resume-ats-optimizer</span>
            </div>
          </div>
        )}

        {kind === "assistant-custom" && (
          <>
            <div className="demo-prompt-box">
              <span className="demo-eyebrow">
                <SlidersHorizontal size={12} />
                {t("aiCustomPromptLabel")}
              </span>
              <p>{t("aiCustomPrompt")}</p>
            </div>
            <FlowConnector />
            <div className="demo-paper demo-polished">
              <div className="demo-paper-heading">
                <span>
                  <Sparkles size={15} />
                  {t("aiCustomResultHeading")}
                </span>
                <Check size={15} />
              </div>
              <p>{t("aiCustomResultText")}</p>
              <div className="demo-paper-footer">
                <span>{t("aiCustomScope")}</span>
                <span>{t("aiCustomKeepRest")}</span>
              </div>
            </div>
          </>
        )}

        {kind === "assistant-review" && (
          <div className="demo-paper demo-review-card">
            <div className="demo-paper-heading">
              <span>
                <Layers size={15} />
                {t("aiReviewHeading")}
              </span>
              <span className="demo-pill-tag">{t("aiReviewSideBySide")}</span>
            </div>
            <div className="demo-diff-stack">
              <div className="demo-diff-row demo-diff-old">
                <span className="demo-diff-label">{t("aiReviewOriginal")}</span>
                <p>{t("before")}</p>
              </div>
              <div className="demo-diff-row demo-diff-new">
                <span className="demo-diff-label">{t("aiReviewSuggested")}</span>
                <p>{t("after")}</p>
              </div>
            </div>
            <div className="demo-action-bar">
              <span className="demo-action-btn demo-action-accept">
                <Check size={13} />
                {t("aiActionAccept")}
              </span>
              <span className="demo-action-btn">
                <X size={13} />
                {t("aiActionReject")}
              </span>
              <span className="demo-action-btn">
                <Pencil size={12} />
                {t("aiActionManual")}
              </span>
            </div>
            <div className="demo-paper-footer">
              <span>{t("aiReviewBatch")}</span>
              <span>{t("aiReviewUndo")}</span>
            </div>
          </div>
        )}

        {kind === "local" && (
          <>
            <div className="demo-device-label">
              <Cloud size={17} />
              {t("yourDevice")}
            </div>
            <div className="demo-archive">
              <div className="demo-archive-heading">
                <ShieldCheck size={19} />
                <span>{t("yourResume")}</span>
                <LockKeyhole size={14} />
              </div>
              {["resume-cloud.db", "resume.pdf"].map((file, index) => (
                <div
                  className="demo-archive-file"
                  style={{ animationDelay: `${index * 140}ms` }}
                  key={file}
                >
                  <span className="demo-file-icon">
                    <FileText size={20} strokeWidth={1.3} />
                  </span>
                  <span>
                    <strong>{file}</strong>
                    <small>{t(index === 0 ? "backup" : "apply")}</small>
                  </span>
                  <Check size={15} />
                </div>
              ))}
              <div className="demo-archive-status">
                <span />
                {t("localTitle")}
              </div>
            </div>
          </>
        )}

        {kind === "export" && (
          <>
            <div className="demo-export-source">
              <FileText size={25} strokeWidth={1.2} />
              <span>{t("yourResume")}</span>
            </div>
            <FlowConnector className="demo-export-connector" />
            <div className="demo-format-grid">
              {[
                { name: "PDF", label: t("apply") },
                { name: "PNG", label: t("share") },
                { name: "JSON", label: t("backup") },
                { name: "Markdown", label: ".md" },
              ].map((format, index) => (
                <div
                  className="demo-format"
                  key={format.name}
                  style={{ animationDelay: `${index * 100 + 100}ms` }}
                >
                  <FileText size={20} strokeWidth={1.2} />
                  <strong>{format.name}</strong>
                  <small>{format.label}</small>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
