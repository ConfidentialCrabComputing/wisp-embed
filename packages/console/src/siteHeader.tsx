import { cancelledAddress, forgetSiteRequest, hostOf } from "./connectRequest.js";

export function SiteHeader({ title, request, leave }: { title: string; request: { siteOrigin: string; returnURL: string }; leave: (address: string) => void }) {
  return (
    <header className="connect-header">
      <div>
        <h2>{title}</h2>
        <p>{hostOf(request.siteOrigin)}</p>
      </div>
      <button
        type="button"
        className="outline-button"
        onClick={() => {
          forgetSiteRequest();
          leave(cancelledAddress(request.returnURL));
        }}
      >
        Cancel and go back
      </button>
    </header>
  );
}
