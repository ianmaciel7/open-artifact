/**
 * Asks the person to confirm the licence of a font whose own cannot be read
 * (a WOFF2 file) before an upload adds it (issue #34): the question is
 * lib/license-ask.ts's, which `uploadFonts` waits on. Closing the dialog
 * answers "no".
 */

import { useSyncExternalStore, type ReactNode } from 'react';
import { ConfirmDialog } from '@openartifactsai/ui';
import { fontLicenseAsk, licenseQuestionText } from '../lib/license-ask.ts';

export function FontLicenseDialog(): ReactNode {
  const question = useSyncExternalStore(fontLicenseAsk.subscribe, fontLicenseAsk.current);
  const text = licenseQuestionText(question?.names ?? []);
  return (
    <ConfirmDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) fontLicenseAsk.answer(false);
      }}
      title={text.title}
      description={text.description}
      confirmLabel={text.confirmLabel}
      cancelLabel={text.cancelLabel}
      initialFocus="cancel"
      onConfirm={() => fontLicenseAsk.answer(true)}
    />
  );
}
