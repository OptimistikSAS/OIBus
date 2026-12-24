const DownloadButton = ({ children, link }) => (
  <p>
    <a rel="nofollow" href={link} className="button button--primary">
      {children}
    </a>
  </p>
);

export default DownloadButton;
