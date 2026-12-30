delete [SELECT Id FROM Contact WHERE Demo_Key__c LIKE 'NW-%'];
delete [SELECT Id FROM Account WHERE Demo_Key__c LIKE 'NW-%'];
Account a = new Account(Name = 'Northwind Demo', Demo_Key__c = 'NW-001', Phone = '(415) 555-0142', Industry = 'Technology', BillingCity = 'San Francisco');
insert a;
insert new Contact(FirstName = 'Alex', LastName = 'Rivera', AccountId = a.Id, Email = 'alex.rivera@example.com', Title = 'Support Lead', Demo_Key__c = 'NW-C-001');
