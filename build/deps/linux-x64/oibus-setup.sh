#!/bin/bash

while [[ $# -gt 0 ]]; do
  case "$1" in
    -b) install_dir="$2"; shift 2;;
    -c) my_data_directory="$2"; shift 2;;
    -k) keep_conf="$2"; shift 2;;
    -n) engine_name="$2"; shift 2;;
    -u) admin_username="$2"; shift 2;;
    -p) admin_password="$2"; shift 2;;
    -port) oibus_port="$2"; shift 2;;
    -https) oibus_https="$2"; shift 2;;
    -user) service_user="$2"; shift 2;;
    -i) init_file="$2"; shift 2;;
    *) shift;;
  esac
done

# The instance name (-n) doubles as the systemd unit name and a registry key filename, so
# anything outside this safe set could corrupt those commands or collide with an unrelated
# file. Reject it outright rather than trying to escape it differently for every consumer.
# (Unlike the JSON engineName default below, this is used as a file/unit name, hence the
# lowercase "oibus" default and no spaces allowed.)
service_name="${engine_name:-oibus}"
if [[ ! "$service_name" =~ ^[A-Za-z0-9._-]+$ ]]; then
  printf 'ERROR: Instance name "%s" contains characters that are not allowed.\n' "$service_name"
  printf 'Allowed characters: letters, digits, dots, hyphens and underscores (no spaces).\n'
  exit 1
fi

# -port must be digits only.
if [[ -n "$oibus_port" ]] && [[ ! "$oibus_port" =~ ^[0-9]+$ ]]; then
  printf 'ERROR: Port "%s" must contain digits only.\n' "$oibus_port"
  exit 1
fi

# -https must be true or false. Omitted, the init file decides: a new OIBus serves HTTPS by default, with a self-signed
# certificate it generates at its first start.
oibus_https="${oibus_https,,}"
if [[ -n "$oibus_https" && "$oibus_https" != "true" && "$oibus_https" != "false" ]]; then
  printf 'ERROR: -https "%s" must be true or false.\n' "$oibus_https"
  exit 1
fi

# -i is the init file to configure the new OIBus with (the template of OIBus when omitted)
if [[ -n "$init_file" ]] && [[ ! -f "$init_file" ]]; then
  printf 'ERROR: The init file "%s" does not exist.\n' "$init_file"
  exit 1
fi

# The default instance keeps the classic "oibus" unit name (sudo systemctl status oibus,
# etc.) for a clean upgrade story; any other name gets its own oibus-<name>.service unit so
# multiple instances can run side by side.
if [[ "${service_name,,}" == "oibus" ]]; then
  unit_name="oibus"
else
  unit_name="oibus-$service_name"
fi
service_file="/etc/systemd/system/$unit_name.service"

# The service runs under an account of its own, which only owns this instance's folders: a flaw in OIBus does not give
# root on the host, nor access to another instance's data. Named after the unit (lowercase, no dot, 32 characters at
# most, as useradd accepts everywhere). -user picks another account, existing or to create; -user root keeps the
# service running as root, for the connectors needing it.
# An existing instance keeps its account unless -user is given: its connectors may need files that only this account
# reaches (a unit without User= runs as root).
if [[ -z "$service_user" && -f "$service_file" ]]; then
  service_user="$(sed -n 's/^User=//p' "$service_file" | head -n 1)"
  service_user="${service_user:-root}"
  kept_existing_account=true
fi
if [[ -z "$service_user" ]]; then
  service_user="${unit_name,,}"
  service_user="${service_user//./-}"
  service_user="${service_user:0:32}"
  service_user_is_default=true
fi
if id -u "$service_user" > /dev/null 2>&1; then
  # An existing account (a directory one may hold dots or capitals): only what could break the unit file or go.sh is
  # refused
  if [[ ! "$service_user" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*\$?$ ]]; then
    printf 'ERROR: User "%s" is not supported (letters, digits, dots, hyphens and underscores).\n' "$service_user"
    exit 1
  fi
elif [[ ! "$service_user" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  printf 'ERROR: User "%s" is not a valid user name (lowercase letters, digits, hyphens and underscores).\n' "$service_user"
  exit 1
fi

if [[ ! "$install_dir" ]]; then
  # Setup work directory
  read -rp "Enter the directory in which you want to install the OIBus binary (default: ./OIBus): " install_dir
  install_dir="${install_dir:=./OIBus}"
fi
if [[ ! -d "$install_dir" ]]; then
  if ! mkdir "$install_dir"; then
    printf "ERROR: Could not set OIBus binary directory properly. Terminating installation process."
    exit 1
  fi
fi

if [[ ! "$my_data_directory" ]]; then
  # Setup data directory
  read -rp "Enter the directory in which you want to save all your OIBus related data, caches, and logs (default: ./OIBusData): " my_data_directory
  my_data_directory="${my_data_directory:=./OIBusData}"
fi
# A new data directory holds the configuration, the key of the secrets and the private key of OIBus: only for the user
# running it (the permissions of an existing one are left to the administrator)
if [[ ! -d "$my_data_directory" ]]; then
  if ! mkdir -m 700 "$my_data_directory"; then
    printf "ERROR: Could not create data directory. Terminating installation process."
    exit 1
  fi
fi

install_path=$(readlink -m "$install_dir")
conf_path=$(readlink -m "$my_data_directory")

# Every OIBus instance must have its own binaries folder and its own data folder. Check the
# machine-wide instance registry before touching anything, so two instances can never end
# up sharing either one. Reinstalling/upgrading the SAME instance into its own existing
# folder is fine (an entry matching our own instance name is skipped).
instances_dir="/etc/oibus/instances"
if [[ -d "$instances_dir" ]]; then
  for instance_file in "$instances_dir"/*; do
    [[ -f "$instance_file" ]] || continue
    other_name=$(basename "$instance_file")
    if [[ "${other_name,,}" == "${service_name,,}" ]]; then
      continue
    fi
    mapfile -t other_lines < "$instance_file"
    other_app_dir="${other_lines[0]}"
    other_data_dir="${other_lines[1]}"
    if [[ "$other_app_dir" == "$install_path" ]]; then
      printf 'ERROR: The installation folder "%s" is already used by OIBus instance "%s".\n' "$install_path" "$other_name"
      printf 'Each OIBus instance must have its own installation folder and its own data directory.\n'
      exit 1
    fi
    if [[ "$other_data_dir" == "$conf_path" ]]; then
      printf 'ERROR: The data directory "%s" is already used by OIBus instance "%s".\n' "$conf_path" "$other_name"
      printf 'Each OIBus instance must have its own installation folder and its own data directory.\n'
      exit 1
    fi
    # Two instance names may give the same account name (Line.1 and line-1, or the same first 32 characters): the
    # instances would share their data, and uninstalling one would remove the account of the other. An account given
    # with -user is shared on purpose.
    if [[ "$service_user_is_default" == "true" && "${other_lines[2]}" == "$service_user" ]]; then
      printf 'ERROR: The user "%s" already runs OIBus instance "%s".\n' "$service_user" "$other_name"
      printf 'Choose another instance name, or another user with -user.\n'
      exit 1
    fi
  done
fi

# Create env file to store the data directory path, used at OIBus startup
touch "$install_dir/oibus-env"
printf "ARG1=--config\nARG2=%s" "$conf_path" > "$install_dir/oibus-env"

if [[ -f "$my_data_directory/oibus.db" ]]; then
  if [[ ! "$keep_conf" ]]; then
    read -rp "An OIBus configuration was found. Do you want to keep it? (Y/n) " keep_conf
    keep_conf="${keep_conf:=Y}"
    while [[ "$keep_conf" != "Y" && "$keep_conf" != "y" ]] && [[ "$keep_conf" != "N" && "$keep_conf" != "n" ]]; do
      read -rp "Invalid input. Please type in Y/y (for yes) or N/n (for no): " keep_conf
    done
  fi
  if [[ "$keep_conf" == "N" ]] || [[ "$keep_conf" == "n" ]]; then
    read -rp "WARNING: Removing the current configuration will delete all credentials, logs and cache data. Are you sure you want to proceed? (y/N) " confirm
    confirm="${confirm:=N}"
    while [[ "$confirm" != "Y" && "$confirm" != "y" ]] && [[ "$confirm" != "N" && "$confirm" != "n" ]]; do
      read -rp "Invalid input. Please type in Y/y (for yes) or N/n (for no): " confirm
    done
    if [[ "$confirm" == "N" ]] || [[ "$confirm" == "n" ]]; then
      keep_conf="Y"
    fi

    if [[ "$keep_conf" == "N" ]] || [[ "$keep_conf" == "n" ]]; then
    #  Remove configuration, cache, error, archive, logs and certs. They will be created at
    #  first OIBus startup. cache/error/archive are independent top-level folders (not
    #  nested under each other), and logs/ bundles both logs.db and metrics.db.
      rm "$conf_path/oibus.db"
      rm "$conf_path/crypto.db"
      rm -rf "$conf_path/cache"
      rm -rf "$conf_path/error"
      rm -rf "$conf_path/archive"
      rm -rf "$conf_path/logs"
      rm -rf "$conf_path/certs"
      rm -rf "$conf_path/helpers"
      # The rollback journals an interrupted write leaves next to the databases, and the part of an init file that
      # could not be applied, which may hold secrets
      rm -f "$conf_path/oibus.db-journal" "$conf_path/crypto.db-journal" "$conf_path/oibus.init.failed.json"
      # The init file is kept when it is the one given with -i: it is read below
      if [[ -z "$init_file" || "$(readlink -m "$init_file")" != "$(readlink -m "$conf_path/oibus.init.json")" ]]; then
        rm -f "$conf_path/oibus.init.json"
      fi
    fi
  fi
fi

# The init file of a new OIBus, applied at its first start: the file given with -i (or the template of OIBus) with the
# options given above (an option omitted keeps the value of the file). OIBus writes it itself, after checking it, and
# writes nothing when the data directory already has a configuration. The options are given through the environment, so
# that no character of the password needs escaping.
init_source=()
if [[ -n "$init_file" ]]; then
  init_source=("$(readlink -m "$init_file")")
fi
if ! ENGINE_NAME="$engine_name" DEFAULT_PORT="$oibus_port" DEFAULT_HTTPS="$oibus_https" \
  ADMIN_USERNAME="$admin_username" ADMIN_PASSWORD="$admin_password" ADMIN_USERNAME_FILE='' ADMIN_PASSWORD_FILE='' \
  ./binaries/oibus --config "$conf_path" --prepareInit "${init_source[@]}"; then
  printf "ERROR: The init file could not be written. Terminating installation process.\n"
  exit 1
fi

# Stop this SAME instance if it is already installed and running. Each instance has its own
# unit file, so this can never touch a different, still-wanted instance's service.
if [[ -f "$service_file" ]]; then
  echo "Stopping $unit_name service..."
  sudo systemctl stop "$unit_name"
  sudo systemctl disable "$unit_name"
  sudo systemctl daemon-reload
  sudo systemctl reset-failed
  echo "OIBus service ($unit_name) has been stopped and disabled."
fi

# Move binary file into install dir, replacing the binaries of a previous installation (mv cannot replace a folder that
# is not empty): the service is stopped
if [[ -n "$install_dir" && -d "$install_dir/binaries" ]] && ! rm -rf "${install_dir:?}/binaries"; then
  printf "ERROR: Could not remove the previous binaries. Terminating installation process."
  exit 1
fi
if ! mv binaries "$install_dir"; then
  printf "ERROR: Could not move OIBus into binary directory. Terminating installation process."
  exit 1
fi
# Move binary file into install dir
if ! mv oibus-launcher "$install_dir"; then
  printf "ERROR: Could not move OIBus launcher into binary directory. Terminating installation process."
  exit 1
fi

# Whether this installer created the account, now or at a previous installation: only such an account is removed with
# the instance (fourth line of the instance registry)
user_created_by_installer=false
if [[ -f "$instances_dir/$service_name" ]]; then
  mapfile -t previous_lines < "$instances_dir/$service_name"
  if [[ "${previous_lines[2]}" == "$service_user" && "${previous_lines[3]}" == "created" ]]; then
    user_created_by_installer=true
  fi
fi

if [[ "$service_user" != "root" ]]; then
  if ! id -u "$service_user" > /dev/null 2>&1; then
    echo "Creating the system user $service_user..."
    nologin_shell="$(command -v nologin || echo /usr/sbin/nologin)"
    if ! useradd --system --user-group --no-create-home --home-dir "$install_path" --shell "$nologin_shell" "$service_user"; then
      printf "ERROR: Could not create the user %s. Terminating installation process." "$service_user"
      exit 1
    fi
    user_created_by_installer=true
  fi
  service_group="$(id -gn "$service_user")"
  # The launcher installs the updates in the installation folder: the account owns the binaries, the launcher and the
  # update and backup folders, and may create files there (the downloaded update, update.json). The folder itself stays
  # root's, with the sticky bit: the account cannot replace the files that stay root's (oibus-env, and go.sh and
  # oibus-uninstall.sh, which an administrator runs as root).
  echo "Giving $service_user the data directory and the installation folder..."
  chown "root:$service_group" "$install_path"
  chmod 1775 "$install_path"
  for owned in binaries oibus-launcher oibus-launcher_backup update update-staging backup update.json; do
    if [[ -e "$install_path/$owned" ]]; then
      chown -R "$service_user:$service_group" "$install_path/$owned"
    fi
  done
  chown -R "$service_user:$service_group" "$conf_path"
  chmod 700 "$conf_path"
else
  # Back to root: the folder no longer needs to be writable by a group
  chown root:root "$install_path"
  chmod 755 "$install_path"
fi

# Installing service file. The account can still listen on ports below 1024 (web server, content endpoints, proxy), but
# gains no other privilege. The folders the connectors read or write (Folder Scanner, File Writer...) are not limited:
# no ProtectSystem nor PrivateTmp. No core dump is written when OIBus crashes: it would hold the secrets of the connectors.
echo "Installing $unit_name service..."
{
  printf "[Unit]\nDescription=OIBus Client\nAfter=network-online.target\n\n"
  printf "[Service]\nWorkingDirectory=%s\nEnvironmentFile=%s/oibus-env\nLimitCORE=0\n" "$install_path" "$install_path"
  if [[ "$service_user" != "root" ]]; then
    printf "User=%s\nGroup=%s\nAmbientCapabilities=CAP_NET_BIND_SERVICE\nNoNewPrivileges=true\n" "$service_user" "$service_group"
  fi
  printf "ExecStart=%s/oibus-launcher %s %s\nRestart=always\nRestartSec=5s\n\n" "$install_path" '$ARG1' '$ARG2'
  printf "[Install]\nWantedBy=default.target"
} > "$service_file"

echo 'Service file successfully created. Enabling OIBus service startup on system boot...'
if ! sudo systemctl enable "$unit_name"; then
  printf "ERROR: Could not enable OIBus service launch on system startup. Terminating installation process."
  exit 1
fi

echo 'Starting OIBus service...'
if ! sudo systemctl start "$unit_name"; then
  printf "ERROR: Could not launch OIBus. Terminating installation process."
  exit 1
fi

# Creating go.sh file
{
  printf '#!/bin/bash\n\n'
  printf "echo 'Stopping %s service... To restart it, enter the following command once this script is over: sudo systemctl start %s'\n" "$unit_name" "$unit_name"
  printf 'sudo systemctl stop %s\n' "$unit_name"
  # Run as the service account, so that the files OIBus creates stay readable by the service
  if [[ "$service_user" != "root" ]]; then
    printf "sudo -u '%s' " "$service_user"
  fi
  printf "%s/oibus-launcher --config '%s'" "$install_path" "$conf_path"
} > "$install_path"/go.sh

if ! chmod 755 "$install_path"/go.sh; then
  echo 'ERROR: Could not set go.sh debug script properly. Terminating installation process.'
  rm "$install_path"/go.sh
  exit 1
fi

# Escape a string for safe embedding as a sed replacement with an @ delimiter: backslash,
# then the delimiter itself, then &  (which sed would otherwise expand to "the whole
# match"). Without this, a folder/data path containing @, \ or & could corrupt the sed
# script below - or, via a crafted value ending in the right sequence, make sed execute
# arbitrary shell commands through its "e" flag.
sed_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//@/\\@}"
  s="${s//&/\\&}"
  printf '%s' "$s"
}

# Updating uninstall script
if [[ -f './oibus-uninstall.sh' ]]; then
  echo 'Setting oibus-uninstall.sh...'

  sed -i "s@OIBUS_INSTALL_FLAG_DIR@$(sed_escape "$install_path")@" ./oibus-uninstall.sh
  sed -i "s@OIBUS_INSTALL_FLAG_DATA_DIR@$(sed_escape "$conf_path")@" ./oibus-uninstall.sh
  sed -i "s@OIBUS_INSTALL_FLAG_SERVICE_FILE@$(sed_escape "$service_file")@" ./oibus-uninstall.sh
  sed -i "s@OIBUS_INSTALL_FLAG_UNIT_NAME@$(sed_escape "$unit_name")@" ./oibus-uninstall.sh
  sed -i "s@OIBUS_INSTALL_FLAG_INSTANCE_NAME@$(sed_escape "$service_name")@" ./oibus-uninstall.sh
  # Only an account this installer created is removed with the instance: an existing one may serve something else
  if [[ "$service_user" != "root" && "$user_created_by_installer" == "true" ]]; then
    sed -i "s@OIBUS_INSTALL_FLAG_SERVICE_USER@$(sed_escape "$service_user")@" ./oibus-uninstall.sh
  else
    sed -i "s@OIBUS_INSTALL_FLAG_SERVICE_USER@@" ./oibus-uninstall.sh
  fi

  if ! mv ./oibus-uninstall.sh "$install_dir"/oibus-uninstall.sh; then
    echo 'ERROR: Could not set uninstall script properly. Terminating install process.'
    exit 1
  fi
fi

# Record this instance (name -> binaries/data folder) so future installs (this script or a
# rerun of it) can detect folder/data clashes against it, and so the uninstaller knows what
# to remove.
mkdir -p "$instances_dir"
if [[ "$user_created_by_installer" == "true" ]]; then user_origin=created; else user_origin=existing; fi
printf '%s\n%s\n%s\n%s\n' "$install_path" "$conf_path" "$service_user" "$user_origin" > "$instances_dir/$service_name"

echo 'Installation procedure completed!'
printf "\nOIBus runs as the user %s.\n" "$service_user"
if [[ "$kept_existing_account" == "true" && "$service_user" == "root" ]]; then
  suggested_user="${unit_name,,}"
  suggested_user="${suggested_user//./-}"
  printf "To run it under an account of its own, run this script again with -user %s, once its connectors can reach\nthe files they use outside the data directory with that account.\n" "${suggested_user:0:32}"
fi
printf "\nUseful commands:\n\tCheck service status:\tsudo systemctl status %s\n\tCheck service-logs:\tsudo journalctl -u %s -n 200 -f\n\n" "$unit_name" "$unit_name"

rm ./oibus-setup.sh
