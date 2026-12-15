#!/bin/bash

dir=OIBUS_INSTALL_FLAG_DIR
# Check if dir default value (OIBUS_INSTALL_FLAG_DIR) has been replaced during the OIBus installation step
check='OIBUS_INSTALL'
check+='_FLAG_DIR'
if [[ "$dir" == "$check" ]]; then
  echo 'ERROR: Uninstall script not initialized. Please remove OIBus related files manually. Exiting uninstall process.'
  exit 1
fi

data_directory=OIBUS_INSTALL_FLAG_DATA_DIR
unit_name=OIBUS_INSTALL_FLAG_UNIT_NAME
instance_name=OIBUS_INSTALL_FLAG_INSTANCE_NAME
service_user=OIBUS_INSTALL_FLAG_SERVICE_USER

# Removing OIBus service
service_file=OIBUS_INSTALL_FLAG_SERVICE_FILE
if [[ -f "$service_file" ]]; then
  if ! sudo systemctl stop "$unit_name"; then
    printf "ERROR: Could not stop OIBus service. Exiting uninstall process."
    exit 1
  fi
  if ! sudo systemctl disable "$unit_name"; then
    printf "ERROR: Could not disable OIBus service. Exiting uninstall process."
    exit 1
  fi
  sudo rm "$service_file"
  if ! sudo systemctl daemon-reload; then
    printf "ERROR: Could not reload daemon. Exiting uninstall process."
    exit 1
  fi
  if ! sudo systemctl reset-failed; then
    printf "ERROR: Exiting uninstall process."
    exit 1
  fi
  echo 'OIBus service was successfully removed.'
else
  # Removed by an earlier run of this script that stopped before the end: the rest is removed all the same
  echo 'OIBus service does not exist: removing the rest of the installation.'
fi

# Remove this instance from the machine-wide instance registry, so its folder/data
# directory becomes available for reuse (this does not touch actual data - only the
# conflict-tracking registration written by oibus-setup.sh).
rm -f "/etc/oibus/instances/$instance_name"
# Then the registry itself, once no instance is left in it
rmdir /etc/oibus/instances 2> /dev/null && rmdir /etc/oibus 2> /dev/null

# Removing OIBus binary and script
if [[ -f "$dir/oibus-launcher" ]]; then
  rm -f "$dir/oibus-launcher"
fi
if [[ -d "$dir/binaries" ]]; then
  rm -rf "$dir/binaries"
fi
if [[ -d "$dir/update" ]]; then
  rm -rf "$dir/update"
fi
if [[ -d "$dir/backup" ]]; then
  rm -rf "$dir/backup"
fi
if [[ -f "$dir/oibus-env" ]]; then
  rm -f "$dir/oibus-env"
fi
if [[ -f "$dir/go.sh" ]]; then
  rm -f "$dir/go.sh"
fi
# Left by a remote update interrupted before the launcher cleaned them up
rm -f "$dir/oibus-launcher_backup" "$dir/update.json"
# The helpers the drivers extract from the OIBus binary at each start: program files rather than data, removed even when
# the data is kept
if [[ -d "$data_directory/helpers" ]]; then
  sudo rm -rf "$data_directory/helpers"
fi

# Remove OIBus Data
read -rp "Do you wish to remove all OIBus data (cache, logs...)? All data, credentials and logs about your current OIBus will be permanently erased. (y/N) " delete_data
delete_data="${delete_data:=N}"
while [[ "$delete_data" != "Y" && "$delete_data" != "y" ]] && [[ "$delete_data" != "N" && "$delete_data" != "n" ]]; do
  read -rp "Invalid input. Please type in Y/y (for yes) or N/n (for no): " delete_data
done

if [[ "$delete_data" == "Y" || "$delete_data" == "y" ]]; then
  # The databases, the rollback journals an interrupted write leaves next to them, and the init file not applied yet (or
  # kept for the registration) with the part of it that could not be applied: both may hold secrets.
  for data_file in oibus.db crypto.db oibus.db-journal crypto.db-journal oibus.init.json oibus.init.failed.json; do
    if [[ -f "$data_directory/$data_file" ]]; then
      sudo rm -f "$data_directory/$data_file"
    fi
  done
  # cache/error/archive are independent top-level folders (not nested under each other),
  # and logs/ bundles both logs.db and metrics.db. certs/ only remains in a data folder of a version older than 4.0.
  if [[ -d "$data_directory/cache/" ]]; then
    sudo rm -rf "$data_directory/cache/"
  fi
  if [[ -d "$data_directory/error/" ]]; then
    sudo rm -rf "$data_directory/error/"
  fi
  if [[ -d "$data_directory/archive/" ]]; then
    sudo rm -rf "$data_directory/archive/"
  fi
  if [[ -d "$data_directory/logs/" ]]; then
    sudo rm -rf "$data_directory/logs/"
  fi
  if [[ -d "$data_directory/certs/" ]]; then
    sudo rm -rf "$data_directory/certs/"
  fi
  # Only if now empty: any other file stays
  sudo rmdir "$data_directory" 2> /dev/null
fi

# Remove the system user the installer created for this instance, unless another instance runs under it (given with
# -user). The data kept, if any, is given to root first: the id of the removed user could go to another account later.
if [[ -n "$service_user" ]] && id -u "$service_user" > /dev/null 2>&1; then
  user_still_used=""
  for instance_file in /etc/oibus/instances/*; do
    [[ -f "$instance_file" ]] || continue
    mapfile -t instance_lines < "$instance_file"
    if [[ "${instance_lines[2]}" == "$service_user" ]]; then
      user_still_used="$(basename "$instance_file")"
    fi
  done
  if [[ -n "$user_still_used" ]]; then
    echo "User $service_user kept: it also runs OIBus instance $user_still_used."
  else
    if [[ -d "$data_directory" ]]; then
      sudo chown -R root:root "$data_directory"
    fi
    if [[ -d "$dir" ]]; then
      sudo chown -R root:root "$dir"
    fi
    if sudo userdel "$service_user"; then
      echo "User $service_user removed."
    else
      echo "WARNING: Could not remove the user $service_user."
    fi
  fi
fi

# Last, this script itself, and the installation folder if nothing else is left in it. Bash keeps reading a removed
# script: it is still open.
rm -f "$dir/oibus-uninstall.sh"
rmdir "$dir" 2> /dev/null
exit 0
