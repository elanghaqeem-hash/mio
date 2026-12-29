import React from 'react';
import { AlertTriangle, HelpCircle } from 'lucide-react';
import { describeAssetAudit, type WorkspaceAssetAudit } from '../../creative/ProjectAssetBridge';

/**
 * Shows the operator that a layer's pixels are missing from the project, or that Mio cannot tell.
 *
 * Every decision about what to say lives in describeAssetAudit, which is a pure function and is
 * tested headlessly; this component only renders its answer. The two tones are kept visually
 * distinct on purpose: a missing source is a loss the operator must act on, while an unverified
 * one is an absence of knowledge and must not be dressed up as a loss.
 */
export const CreativeAssetAuditNotice: React.FC<{ audit: WorkspaceAssetAudit | undefined; className?: string }> = ({ audit, className = '' }) => {
  const notice = describeAssetAudit(audit);
  // Returning null rather than an empty wrapper, so a caller can position this without leaving a
  // stray element behind on the common case where there is nothing to report.
  if (!notice) return null;

  const missing = notice.tone === 'missing';
  return (
    <div
      role="status"
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${
        missing ? 'border-amber-500/60 bg-amber-500/10 text-amber-200' : 'border-gray-700 bg-gray-800/40 text-gray-400'
      } ${className}`}
    >
      {missing ? <AlertTriangle size={13} className="mt-px shrink-0" /> : <HelpCircle size={13} className="mt-px shrink-0" />}
      <div className="min-w-0">
        <div className="font-bold">{notice.headline}</div>
        <div className="break-words opacity-90">{notice.detail}</div>
      </div>
    </div>
  );
};
