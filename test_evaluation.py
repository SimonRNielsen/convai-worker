
import requests
import json

# Cloudflare Worker endpoint
url = "https://convai-auth.simonrn.workers.dev/evaluate"

# Request body
payload = {
    "session_id": "4eb58d90-c12f-4840-bb46-ee0855909c97",
    "character_id": "d9f6777c-8e0e-4d28-9518-e7569be85ea0",
    "evaluation_profile_id": "kitwood-v1"
}

headers = {
    "Content-Type": "application/json"
}


def decode_nested_json(value):
    """Parse JSON strings nested inside the response."""
    if isinstance(value, dict):
        return {
            key: decode_nested_json(item)
            for key, item in value.items()
        }

    if isinstance(value, list):
        return [decode_nested_json(item) for item in value]

    if isinstance(value, str):
        text = value.strip()

        if text.startswith("{") or text.startswith("["):
            try:
                return decode_nested_json(json.loads(text))
            except json.JSONDecodeError:
                pass

    return value


def find_evaluation(data):
    """Find the evaluation object in the response."""
    if isinstance(data, dict):
        if "summary" in data and "criteria" in data:
            return data

        for value in data.values():
            result = find_evaluation(value)
            if result is not None:
                return result

    elif isinstance(data, list):
        for item in data:
            result = find_evaluation(item)
            if result is not None:
                return result

    return None


def print_list(title, items):
    print(f"\n{'=' * 60}")
    print(title.upper())
    print("=" * 60)

    if not items:
        print("Ingen data.")
        return

    for item in items:
        print(f"\n• {item}")


def print_evaluation(data):
    evaluation = find_evaluation(data)

    if evaluation is None:
        print("\nKunne ikke finde evalueringsstrukturen.")
        print(json.dumps(data, indent=4, ensure_ascii=False))
        return

    print("\n" + "=" * 60)
    print("EVALUERING")
    print("=" * 60)

    print("\nSAMLET VURDERING")
    print("-" * 60)
    print(evaluation.get("summary", "Ingen samlet vurdering."))

    print("\nEVALUERINGSPARAMETRE")
    print("=" * 60)

    for criterion in evaluation.get("criteria", []):
        print(f"\n{criterion.get('name', 'Ukendt parameter')}")
        print(f"Vurdering: {criterion.get('rating', 'Ikke angivet')}")

        print("\nEvidens:")
        print(criterion.get("evidence", "Ingen evidens."))

        print("\nFeedback:")
        print(criterion.get("feedback", "Ingen feedback."))

        print("-" * 60)

    print_list("Dine styrker", evaluation.get("strengths", []))
    print_list("Udviklingsområder", evaluation.get("improvements", []))
    print_list("Anbefalinger", evaluation.get("recommendations", []))


try:
    print("Sending evaluation request...")

    response = requests.post(
        url,
        headers=headers,
        json=payload,
        timeout=120
    )

    print(f"\nHTTP Status: {response.status_code}")

    try:
        response.raise_for_status()

        result = response.json()
        result = decode_nested_json(result)

        print_evaluation(result)

    except requests.exceptions.HTTPError:
        print("\nHTTP Error:")
        print(response.text)

    except ValueError:
        print("\nResponse was not valid JSON:")
        print(response.text)

except requests.exceptions.Timeout:
    print("Request timed out.")

except requests.exceptions.RequestException as error:
    print(f"Request failed: {error}")
