#!/usr/bin/env bash
#
# The cluster's public entry, shared by Soulseeker and Farseer: Envoy Gateway
# (its CRDs, then the controller), then the `gateway` release (Gateway `public` in namespace
# `gateway`, its DigitalOcean load balancer and the HTTP redirects).
# Idempotent: run it again to upgrade, or to pick up a change in Cloudflare's
# address list.
#
# Creating the load balancer costs money (about $12 a month).
#
# Usage:
#   deploy/scripts/install-gateway.sh
#
# Environment:
#   ENVOY_GATEWAY_VERSION (v1.10.1)  the Envoy Gateway Helm chart version
#   NAMESPACE (gateway)
#   ORIGIN_CERT_FILE, ORIGIN_KEY_FILE   optional: the Cloudflare Origin CA
#       certificate and its private key, as downloaded (PEM). When both are set
#       the Secret is created or replaced from them; otherwise it must exist.
#       Keep the files out of the repository and delete them afterwards.
#   GATEWAY_HELM_ARGS                   extra arguments for the release

set -euo pipefail

ENVOY_GATEWAY_VERSION="${ENVOY_GATEWAY_VERSION:-v1.10.1}"
NAMESPACE="${NAMESPACE:-gateway}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TLS_SECRET=origin-tls

for tool in kubectl helm curl; do
  command -v "$tool" >/dev/null || { echo "error: ${tool} is not installed" >&2; exit 1; }
done

echo "cluster:       $(kubectl config current-context)"
echo "namespace:     ${NAMESPACE}"
echo "envoy gateway: ${ENVOY_GATEWAY_VERSION}"
echo

echo "==> Envoy Gateway CRDs"
# Only Envoy Gateway's own CRDs. DigitalOcean Kubernetes installs the Gateway
# API CRDs itself (for its Cilium gateway) and an admission policy refuses any
# change to them, so the controller chart below must not apply its copies:
# Helm 4 server-side applies chart CRDs and fails on the conflict.
# Rendered and applied with kubectl rather than installed as a release: the
# CRDs are larger than the 1 MiB Secret Helm keeps each release in.
helm template eg-crds oci://docker.io/envoyproxy/gateway-crds-helm \
  --version "$ENVOY_GATEWAY_VERSION" \
  --set crds.envoyGateway.enabled=true \
  --set crds.gatewayAPI.enabled=false \
  | kubectl apply --server-side --force-conflicts -f -
kubectl create namespace envoy-gateway-system --dry-run=client -o yaml | kubectl apply -f -
echo

echo "==> Envoy Gateway (controller)"
# The controller's requests are cut from the chart's 100m / 256 Mi (it uses
# 4m / 67 Mi, 2027-01-01): the two nodes are packed by requests.
# GatewayNamespace mode: each Gateway's Envoy pods and load balancer Service
# are created in the Gateway's own namespace, so the applications'
# NetworkPolicies can admit them by namespace (`gateway`).
helm upgrade --install eg oci://docker.io/envoyproxy/gateway-helm \
  --version "$ENVOY_GATEWAY_VERSION" \
  --namespace envoy-gateway-system \
  --skip-crds \
  --set config.envoyGateway.provider.kubernetes.deploy.type=GatewayNamespace \
  --set deployment.envoyGateway.resources.requests.cpu=25m \
  --set deployment.envoyGateway.resources.requests.memory=128Mi \
  --wait --timeout 10m
echo

kubectl create namespace "$NAMESPACE" --dry-run=client -o yaml | kubectl apply -f -

if [ -n "${ORIGIN_CERT_FILE:-}" ] && [ -n "${ORIGIN_KEY_FILE:-}" ]; then
  kubectl create secret tls "$TLS_SECRET" \
    --namespace "$NAMESPACE" \
    --cert="$ORIGIN_CERT_FILE" --key="$ORIGIN_KEY_FILE" \
    --dry-run=client -o yaml | kubectl apply -f -
elif ! kubectl get secret "$TLS_SECRET" --namespace "$NAMESPACE" >/dev/null 2>&1; then
  echo "error: secret/${TLS_SECRET} does not exist in ${NAMESPACE}." >&2
  echo "       Set ORIGIN_CERT_FILE and ORIGIN_KEY_FILE to the Cloudflare Origin CA certificate and key." >&2
  exit 1
fi

# Cloudflare's published IPv4 ranges, read now rather than kept in the repo.
# The load balancer has an IPv4 address only, so Cloudflare reaches it over IPv4.
RANGES="$(curl -fsS https://www.cloudflare.com/ips-v4 | tr -d '\r' | grep -E '^[0-9.]+/[0-9]+$' | paste -sd, -)"
if [ -z "$RANGES" ]; then
  echo "error: could not read Cloudflare's address ranges from https://www.cloudflare.com/ips-v4" >&2
  exit 1
fi
echo "load balancer accepts: ${RANGES}"
echo

echo "==> Gateway"
# shellcheck disable=SC2086
helm upgrade --install gateway "$ROOT/helm/gateway" \
  --namespace "$NAMESPACE" \
  --set "loadBalancer.sourceRanges={${RANGES}}" \
  --wait --timeout 5m \
  ${GATEWAY_HELM_ARGS:-}

echo
echo "Waiting for the load balancer (a few minutes the first time)..."
kubectl wait gateway/public --namespace "$NAMESPACE" --for=condition=Programmed --timeout 15m
ADDRESS="$(kubectl get gateway/public --namespace "$NAMESPACE" -o jsonpath='{.status.addresses[0].value}')"

echo
kubectl get pods,svc --namespace "$NAMESPACE"
echo
echo "Load balancer address: ${ADDRESS}"
echo "Point the proxied Cloudflare A records (apex, api, www) at it."
