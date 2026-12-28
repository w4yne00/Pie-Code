use super::MessageRecord;

pub(crate) fn is_user_round(record: &MessageRecord) -> bool {
    let meta = record.meta.as_ref();
    record.role == "user"
        && meta
            .and_then(|value| value.get("parentToolCallId"))
            .and_then(|value| value.as_str())
            .is_none()
        && meta.and_then(|value| value.get("modelSystem")).is_none()
        && meta.and_then(|value| value.get("sessionMessage")).is_none()
}
