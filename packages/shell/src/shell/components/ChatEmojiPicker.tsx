/**
 * Every emoji, with search, for a chat reaction: the Frimousse picker (MIT) over Emojibase's data (MIT), dressed
 * in the Shell's own tokens. The data comes from the bundle, in its own chunk, so the picker asks no other site for
 * anything and works offline.
 */
import { EmojiPicker, type EmojiData, type EmojiDataResolver } from 'frimousse';

/** The newest emoji version that the systems people use here draw; newer ones would show as empty boxes. */
const EMOJI_VERSION = 15;
const TONES = ['none', 'light', 'medium-light', 'medium', 'medium-dark', 'dark'] as const;
const title = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Emojibase's Portuguese data as the picker wants it. */
const bundled: EmojiDataResolver = async () => {
  const [{ default: emojis }, { default: messages }] = await Promise.all([
    import('emojibase-data/pt/data.json'), import('emojibase-data/pt/messages.json'),
  ]);
  const skinTones = {} as EmojiData['skinTones'];
  for (const tone of messages.skinTones) skinTones[tone.key as keyof EmojiData['skinTones']] = title(tone.message);
  return {
    locale: 'pt',
    categories: messages.groups.filter((g) => g.key !== 'component').map((g) => ({ index: g.order, label: title(g.message) })),
    skinTones,
    emojis: emojis.filter((e) => e.group !== undefined && e.version <= EMOJI_VERSION).map((e) => {
      const skins = {} as NonNullable<EmojiData['emojis'][number]['skins']>;
      for (const skin of e.skins ?? []) {
        const tone = typeof skin.tone === 'number' ? TONES[skin.tone] : undefined;
        if (tone) skins[tone] = skin.emoji;
      }
      return { emoji: e.emoji, category: e.group!, version: e.version, label: title(e.label), tags: e.tags ?? [],
        ...(e.skins?.length ? { skins } : {}) };
    }),
  };
};

export default function ChatEmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  return <EmojiPicker.Root locale="pt" columns={8} resolveEmojiData={bundled} onEmojiSelect={({ emoji }) => onPick(emoji)}
    // The menu around it reads keys for its own items: what is typed here stays here. The picker itself listens on
    // the document, which a stopped key never reaches, so Enter and the arrows are handed to it there.
    onKeyDown={(event) => {
      if (event.key === 'Escape' || event.key === 'Tab') return;
      event.stopPropagation();
      if (event.key !== 'Enter' && !event.key.startsWith('Arrow')) return;
      // Only a plain key is the picker's: one that composes a character, or comes with a modifier (Shift and an arrow
      // selects text), belongs to the field. A held arrow keeps walking; a held Enter picks once.
      const native = event.nativeEvent;
      if (native.isComposing || native.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.repeat && event.key === 'Enter') { event.preventDefault(); return; }
      const handed = new KeyboardEvent('keydown', { key: event.key, repeat: event.repeat, cancelable: true });
      document.dispatchEvent(handed);
      if (handed.defaultPrevented) event.preventDefault();
    }}
    className="mb-1 flex h-64 w-[17.5rem] max-w-full flex-col border-y border-line pt-1 motion-safe:animate-[oa-rise_160ms_ease-out]">
    <EmojiPicker.Search aria-label="Buscar emoji" placeholder="Buscar emoji" autoFocus
      className="mx-1 mb-1 h-8 rounded-control border border-line bg-surface-2 px-2 text-xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent" />
    <EmojiPicker.Viewport className="min-h-0 flex-1 outline-none">
      <EmojiPicker.Loading className="absolute inset-0 grid place-items-center text-xs text-fg-muted">Carregando…</EmojiPicker.Loading>
      <EmojiPicker.Empty className="absolute inset-0 grid place-items-center text-xs text-fg-muted">Nenhum emoji encontrado.</EmojiPicker.Empty>
      <EmojiPicker.List className="select-none pb-1" components={{
        CategoryHeader: ({ category, ...props }) => <div {...props} className="bg-surface px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">{category.label}</div>,
        Row: ({ children, ...props }) => <div {...props} className="px-1">{children}</div>,
        Emoji: ({ emoji, ...props }) => <button {...props} title={emoji.label}
          className="grid size-8 place-items-center rounded-control text-base data-[active]:bg-hover">{emoji.emoji}</button>,
      }} />
    </EmojiPicker.Viewport>
  </EmojiPicker.Root>;
}
