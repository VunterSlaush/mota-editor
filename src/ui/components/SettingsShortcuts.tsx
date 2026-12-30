import { shortcutGroups } from "../../core/entities/shortcuts";
import { IS_MAC } from "../platform";

/** UI — every keyboard shortcut there is, to look one up. */
export function SettingsShortcuts() {
  return (
    <div className="settings-section">
      <h2 className="settings-section__title">Shortcuts</h2>
      {!IS_MAC && (
        <p className="settings-section__hint">
          While the keyboard is in a terminal, Ctrl and a letter is the shell's.
        </p>
      )}
      {shortcutGroups(IS_MAC).map((group) => (
        <section key={group.title} className="shortcut-group">
          <h3 className="settings-section__subtitle">{group.title}</h3>
          <dl className="shortcut-list">
            {group.rows.map((row) => (
              <div key={row.label} className="shortcut-list__row">
                <dt>{row.label}</dt>
                <dd>
                  <kbd>{row.keys}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
