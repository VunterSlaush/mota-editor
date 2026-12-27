//! Which addresses may leave the app. They come from an agent, and the system
//! would open far more than web pages: other apps have schemes of their own.

const ALLOWED: [&str; 3] = ["http://", "https://", "mailto:"];

pub fn may_be_opened(address: &str) -> bool {
    let address = address.to_ascii_lowercase();
    ALLOWED.iter().any(|scheme| address.starts_with(scheme))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_pages_and_mail_may_be_opened() {
        assert!(may_be_opened("https://example.com/a?b=c"));
        assert!(may_be_opened("HTTP://example.com"));
        assert!(may_be_opened("mailto:someone@example.com"));
    }

    #[test]
    fn nothing_else_may() {
        for address in [
            "",
            "tel:123",
            "shortcuts://run",
            "file:///etc/hosts",
            "example.com",
        ] {
            assert!(!may_be_opened(address), "{address}");
        }
    }
}
