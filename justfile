set shell := ["bash", "-euo", "pipefail", "-c"]
set positional-arguments

default:
    @just --list

# Build the standalone backend for the Debian server
backend-build:
    ./backend/deploy.sh build

# Build and install the backend over SSH
backend-install *ansible_args: backend-build
    ansible-playbook --ask-become-pass -i backend/ansible/inventory.ini backend/ansible/deploy.yml "$@"

# Validate the Ansible playbook without connecting to the server
backend-check:
    ansible-playbook --syntax-check -i backend/ansible/inventory.ini backend/ansible/deploy.yml
