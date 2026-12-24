import styles from './styles.module.css';

/**
 * A diagram of steps linked by arrows, whose text is translated with its page and follows the theme.
 *
 * `steps` is a list of `{ title, text, meta, main }`: `meta` is the label over the title, `main` highlights the step.
 * `label` describes the diagram.
 */
const Flow = ({ steps, label }) => (
  <ol className={styles.flow} aria-label={label}>
    {steps.map(({ title, text, meta, main }) => (
      <li key={title} className={main ? styles.main : undefined}>
        {meta && <span className="meta-label">{meta}</span>}
        <strong>{title}</strong>
        {text && <span>{text}</span>}
      </li>
    ))}
  </ol>
);

export default Flow;
