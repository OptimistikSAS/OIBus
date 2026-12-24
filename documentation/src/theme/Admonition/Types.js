import Translate from '@docusaurus/Translate';
import DefaultAdmonitionTypes from '@theme-original/Admonition/Types';
import AdmonitionLayout from '@theme/Admonition/Layout';

const ConceptIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path
      fillRule="evenodd"
      d="M8 1a5 5 0 0 0-3 9c.6.5 1 1.100 1 1.800V12h4v-.2c0-.7.400-1.300 1-1.800a5 5 0 0 0-3-9ZM6 13v.500A1.500 1.500 0 0 0 7.500 15h1a1.500 1.500 0 0 0 1.500-1.500V13H6Z"
    />
  </svg>
);

/** `:::concept[What is …?]` explains a notion of networks, protocols or logic a newcomer may not know. */
const Concept = props => (
  <AdmonitionLayout
    icon={<ConceptIcon />}
    title={
      <Translate id="theme.admonition.concept" description="The default label used for the Concept admonition (:::concept)">
        concept
      </Translate>
    }
    {...props}
    className="alert alert--concept"
  >
    {props.children}
  </AdmonitionLayout>
);

export default { ...DefaultAdmonitionTypes, concept: Concept };
