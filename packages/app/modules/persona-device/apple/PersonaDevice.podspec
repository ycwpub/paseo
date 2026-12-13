Pod::Spec.new do |s|
  s.name = 'PersonaDevice'
  s.version = '0.1.0'
  s.summary = 'Authorized Persona platform adapters for Paseo'
  s.description = s.summary
  s.license = { :type => 'Apache-2.0 AND MIT', :file => '../LICENSE.persona' }
  s.author = 'Paseo'
  s.homepage = 'https://paseo.sh'
  s.platforms = { :ios => '17.0' }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = 'PersonaDeviceModule.swift', 'Sources/PersonaDeviceCore/**/*.swift'
  s.frameworks = 'Contacts', 'EventKit', 'CoreLocation', 'Photos', 'HealthKit', 'HomeKit', 'UserNotifications', 'MediaPlayer', 'MessageUI'
end
