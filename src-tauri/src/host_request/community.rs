use super::{
    allows_origin, byte_grants, request_deadline, send_request_with_policy, validate_request,
};
use super::{HostCalls, HostRequest, HostResponse, PluginManager};
use crate::credential_service::CredentialService;
use crate::identity::IdentityHost;
use crate::oauth_callback::OAuthCallbackHost;
use reqwest::header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::Deserialize;
use tauri::ipc::JavaScriptChannelId;
use tauri::{Manager, State, Webview};
use tauri_plugin_opener::OpenerExt;
use url::Url;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CommunityRequest {
    path: String,
    method: Option<String>,
    body: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BrowserAuth {
    start_path: String,
    complete_path: String,
}

fn owned_url(origin: &Url, id: &str, path: &str) -> Result<Url, String> {
    let prefix = format!("/plugins/{id}/");
    if path.strip_prefix(&prefix).is_none_or(|rest| {
        rest.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        })
    }) {
        return Err("Community requests require a canonical plugin-owned path".into());
    }
    origin
        .join(path)
        .map_err(|_| "Invalid community request path".into())
}

struct Scope<'a> {
    manager: State<'a, PluginManager>,
    calls: State<'a, HostCalls>,
    page: u64,
    credentials: State<'a, CredentialService>,
    identity: State<'a, IdentityHost>,
    id: &'a str,
    revision: &'a str,
    viewer: &'a str,
    origin: Url,
}

impl Scope<'_> {
    async fn check(&self) -> Result<(), String> {
        let grants = byte_grants(self.manager.clone(), self.id, self.revision).await?;
        if self.calls.context("main")?.page != self.page
            || !allows_origin(&grants, &self.origin)
            || self.credentials.open_community()? != self.origin
            || self.identity.viewer().await? != self.viewer
        {
            return Err("The active community or identity is unavailable or changed".into());
        }
        Ok(())
    }

    async fn send(&self, input: CommunityRequest) -> Result<HostResponse, String> {
        let url = owned_url(&self.origin, self.id, &input.path)?;
        let request = HostRequest {
            url: url.to_string(),
            method: input.method.unwrap_or_else(|| "GET".into()),
            headers: Default::default(),
            body: input.body,
            timeout_ms: input.timeout_ms,
        };
        let (url, method, mut headers) = validate_request(&request)?;
        if matches!(method, reqwest::Method::GET | reqwest::Method::HEAD) && request.body.is_some()
        {
            return Err("This community request method does not take a body".into());
        }
        let deadline = request_deadline(request.timeout_ms)?;
        self.check().await?;
        let proof = crate::relay_admin::sign_nip98(
            &self.identity,
            self.viewer,
            method.as_str(),
            &url,
            request.body.as_deref().unwrap_or_default().as_bytes(),
        )
        .await?;
        self.check().await?;
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&proof).map_err(|_| "Invalid proof")?,
        );
        if request.body.is_some() {
            headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        }
        let result =
            send_request_with_policy(url, method, headers, request.body, deadline, true).await?;
        self.check().await?;
        Ok(result)
    }

    async fn post(&self, path: String, body: serde_json::Value) -> Result<HostResponse, String> {
        self.send(CommunityRequest {
            path,
            method: Some("POST".into()),
            body: Some(body.to_string()),
            timeout_ms: None,
        })
        .await
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn plugin_host_community_request<R: tauri::Runtime>(
    webview: Webview<R>,
    manager: State<'_, PluginManager>,
    calls: State<'_, HostCalls>,
    credentials: State<'_, CredentialService>,
    identity: State<'_, IdentityHost>,
    id: String,
    revision: String,
    origin: String,
    viewer: String,
    request: CommunityRequest,
) -> Result<HostResponse, String> {
    let page = calls.context(webview.label())?.page;
    Scope {
        manager,
        calls,
        page,
        credentials,
        identity,
        id: &id,
        revision: &revision,
        viewer: &viewer,
        origin: crate::relay::origin(&origin)?,
    }
    .send(request)
    .await
}

struct Callback<'a>(&'a OAuthCallbackHost, String);
impl Drop for Callback<'_> {
    fn drop(&mut self) {
        let _ = self.0.cancel(&self.1);
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn plugin_host_community_browser_auth<R: tauri::Runtime>(
    webview: Webview<R>,
    manager: State<'_, PluginManager>,
    calls: State<'_, HostCalls>,
    credentials: State<'_, CredentialService>,
    identity: State<'_, IdentityHost>,
    callbacks: State<'_, OAuthCallbackHost>,
    id: String,
    revision: String,
    origin: String,
    viewer: String,
    request: BrowserAuth,
    on_opened: Option<JavaScriptChannelId>,
) -> Result<HostResponse, String> {
    let page = calls.context(webview.label())?.page;
    let scope = Scope {
        manager,
        calls,
        page,
        credentials,
        identity,
        id: &id,
        revision: &revision,
        viewer: &viewer,
        origin: crate::relay::origin(&origin)?,
    };
    owned_url(&scope.origin, &id, &request.complete_path)?;
    scope.check().await?;
    let app = webview.app_handle().clone();
    let origin = scope.origin.as_str();
    let attempt = callbacks.begin_handoff(&format!("plugin-community:{id}"), origin)?;
    let guard = Callback(callbacks.inner(), attempt.id);
    let start = scope
        .post(
            request.start_path,
            serde_json::json!({ "returnTo": attempt.callback_url }),
        )
        .await?;
    if !(200..300).contains(&start.status) {
        return Ok(start);
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Launch {
        authorize_url: String,
    }
    let Launch { authorize_url } = serde_json::from_str(&start.body)
        .map_err(|_| "The community returned an invalid browser authorization URL")?;
    let url = Url::parse(&authorize_url)
        .map_err(|_| "The community returned an invalid browser authorization URL")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || authorize_url.len() > 4096
    {
        return Err("The community returned an invalid browser authorization URL".into());
    }
    let launch = tauri::async_runtime::spawn_blocking(move || {
        app.opener().open_url(url.to_string(), None::<&str>).is_ok()
    });
    if !matches!(
        tokio::time::timeout(std::time::Duration::from_secs(5), launch).await,
        Ok(Ok(true))
    ) {
        return Err("Could not open the authorization browser".into());
    }
    if let Some(on_opened) = on_opened {
        on_opened
            .channel_on(webview)
            .send(guard.1.clone())
            .map_err(|_| "Could not report that the authorization browser opened")?;
    }
    let callback = callbacks.wait(&guard.1).await?;
    let code = callback
        .parameters
        .iter()
        .find(|(name, _)| name == "code")
        .filter(|_| !callback.parameters.iter().any(|(name, _)| name == "error"))
        .map(|(_, code)| code)
        .ok_or("Browser authorization did not complete. Try again.")?;
    scope
        .post(request.complete_path, serde_json::json!({ "code": code }))
        .await
}

#[tauri::command]
pub(crate) fn plugin_host_community_browser_auth_cancel<R: tauri::Runtime>(
    webview: Webview<R>,
    calls: State<'_, HostCalls>,
    callbacks: State<'_, OAuthCallbackHost>,
    id: String,
    attempt: String,
) -> Result<(), String> {
    calls.context(webview.label())?;
    callbacks.cancel_handoff(&format!("plugin-community:{id}"), &attempt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn community_requests_stay_under_the_owning_plugin_path() {
        let origin = Url::parse("https://community.example.org/").unwrap();
        assert_eq!(
            owned_url(
                &origin,
                "example.calendar",
                "/plugins/example.calendar/events"
            )
            .unwrap()
            .as_str(),
            "https://community.example.org/plugins/example.calendar/events",
        );
        for rejected in [
            "/query",
            "//other.example.org/plugins/example.calendar/events",
            "https://other.example.org/plugins/example.calendar/events",
            "/plugins/example.calendar",
            "/plugins/example.calendar-new/events",
            "/plugins/example.tasks/events",
            "/plugins/example.calendar/../example.tasks/events",
            "/plugins/example.calendar/%2e%2e/example.tasks/events",
            "/plugins/example.calendar/something%2Fevents",
            "/plugins/example.calendar/evil\\events",
            "/plugins/example.calendar/events?viewer=other",
            "/plugins/example.calendar/events#anything",
        ] {
            assert!(owned_url(&origin, "example.calendar", rejected).is_err());
        }
    }
}
