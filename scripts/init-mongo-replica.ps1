param(
  [string]$ContainerName = "chatty-mongo-integration"
)

$script = @"
try {
  const status = rs.status();
  if (status.ok === 1) {
    print('Replica set already initialized');
  }
} catch (error) {
  rs.initiate({
    _id: 'rs0',
    members: [{ _id: 0, host: '127.0.0.1:27017' }]
  });
  print('Replica set initialized');
}
"@

docker exec $ContainerName mongosh --quiet --eval $script
