import Redoc from '@theme/Redoc';

import styles from './styles.module.css';

export default function RedocWrapper({ spec }) {
  return (
    <div className={styles.redocContainer}>
      <Redoc spec={spec} />
    </div>
  );
}
